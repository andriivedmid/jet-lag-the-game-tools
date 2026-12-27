import type { AreaOp, Bounds, LatLng, TransitStation } from "../types";
import { boundsFor, decodeMask } from "./geo";
import { boundaryBounds, padBounds, pointInBoundary, type BoundaryRing } from "./boundary";

export type Ring = Array<[number, number]>;

export interface OrganicRenderResult {
  dataUrl: string;
  coveragePct: number;
  fullCoverage: boolean;
  /** Alive station-zone union rings, in normalized grid coordinates (0..grid). */
  rings: Ring[];
  /** Eliminated stations' zone union rings, in normalized grid coordinates (0..grid). */
  deadRings: Ring[];
  /** Actual cut-away area: dead zones minus any area still covered by an alive zone. */
  cutRings: Ring[];
  /** Grid size used for the rings; maps x/y to [0..grid] across the overlay bounds. */
  grid: number;
}

// ---------------------------------------------------------------------------
// Marching squares on a binary grid (grid nodes sit at pixel centres).
// Returns closed rings in grid units [0..n].
// ---------------------------------------------------------------------------
export function extractContours(inside: Uint8Array, n: number, minArea = 0.4): Ring[] {
  const adjacency = new Map<string, string[]>();
  const connect = (a: string, b: string) => {
    const la = adjacency.get(a);
    if (la) la.push(b);
    else adjacency.set(a, [b]);
    const lb = adjacency.get(b);
    if (lb) lb.push(a);
    else adjacency.set(b, [a]);
  };
  const topEdge = (r: number, c: number) => `h:${r}:${c}`;
  const bottomEdge = (r: number, c: number) => `h:${r + 1}:${c}`;
  const leftEdge = (r: number, c: number) => `v:${r}:${c}`;
  const rightEdge = (r: number, c: number) => `v:${r}:${c + 1}`;

  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const tl = inside[r * n + c] === 1;
      const tr = inside[r * n + c + 1] === 1;
      const br = inside[(r + 1) * n + c + 1] === 1;
      const bl = inside[(r + 1) * n + c] === 1;
      if (tl === tr && tr === br && br === bl) continue;
      const edges: string[] = [];
      if (tl !== tr) edges.push(topEdge(r, c));
      if (tr !== br) edges.push(rightEdge(r, c));
      if (br !== bl) edges.push(bottomEdge(r, c));
      if (bl !== tl) edges.push(leftEdge(r, c));
      if (edges.length === 2) {
        connect(edges[0], edges[1]);
      } else if (edges.length === 4) {
        // Checkerboard saddle: keep the two inside corners as separate pieces.
        if (tl) {
          connect(edges[0], edges[3]);
          connect(edges[1], edges[2]);
        } else {
          connect(edges[0], edges[1]);
          connect(edges[2], edges[3]);
        }
      }
    }
  }

  const pointOf = (edge: string): [number, number] => {
    const [kind, rs, cs] = edge.split(":");
    const r = Number(rs);
    const c = Number(cs);
    if (kind === "h") return [c + 1, r + 0.5];
    return [c + 0.5, r + 1];
  };

  const rings: Ring[] = [];
  const visited = new Set<string>();
  for (const start of adjacency.keys()) {
    if (visited.has(start)) continue;
    const loopEdges: string[] = [];
    let prev = "";
    let cur = start;
    let guard = 0;
    while (guard++ < 500000) {
      if (visited.has(cur)) break;
      visited.add(cur);
      loopEdges.push(cur);
      const nbrs = adjacency.get(cur) ?? [];
      const next = nbrs.find((x) => x !== prev && !visited.has(x)) ?? nbrs.find((x) => x === start && loopEdges.length > 2);
      if (!next) break;
      if (next === start) break;
      prev = cur;
      cur = next;
    }
    if (loopEdges.length < 3) continue;
    const pts = loopEdges.map(pointOf);
    const first = loopEdges[0];
    const last = loopEdges[loopEdges.length - 1];
    const nbrsLast = adjacency.get(last) ?? [];
    if (!nbrsLast.includes(first) && loopEdges.length < 4) continue;
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % pts.length];
      area += x1 * y2 - x2 * y1;
    }
    if (Math.abs(area) / 2 < minArea) continue;
    rings.push(pts);
  }
  return rings;
}

/** Chaikin corner cutting on a closed ring. Straight edges stay straight; corners become organic curves. */
export function chaikin(ring: Ring, iterations = 2): Ring {
  let pts = ring;
  for (let k = 0; k < iterations; k++) {
    if (pts.length < 3) break;
    const next: Ring = [];
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      next.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1]);
      next.push([0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
    }
    pts = next;
  }
  return pts;
}

export interface OrganicOptions {
  stations: TransitStation[];
  alive: boolean[] | Uint8Array;
  center: LatLng;
  /** Radius of a circular board. Ignored when `boundary` is provided. */
  radiusKm?: number;
  /** Polygon board (city boundary). Takes precedence over `radiusKm`. */
  boundary?: BoundaryRing[];
  /** Overlay bounds; defaults to the circle's bounding box or a padded boundary bbox. */
  bounds?: Bounds;
  zoneRadiusM: number;
  /** For tests / headless usage: return rings & coverage without a canvas. */
  noCanvas?: boolean;
}

export interface OrganicGeometry {
  rings: Ring[];
  coverage: number;
  grid: number;
  bounds: Bounds;
  /** Physical size represented by the overlay, in km. */
  widthKm: number;
  heightKm: number;
  hasBoundary: boolean;
}

type NormalizedRing = { outer: Ring; holes: Ring[] };

function normalizedBoundary(boundary: BoundaryRing[], b: Bounds, u: number): NormalizedRing[] {
  const toPt = (p: LatLng): [number, number] => [((p.lng - b.west) / (b.east - b.west)) * u, ((b.north - p.lat) / (b.north - b.south)) * u];
  return boundary.map((r) => ({ outer: r.outer.map(toPt), holes: r.holes.map((h) => h.map(toPt)) }));
}

function pointInNumericRing(ring: Ring, x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInNumericBoundary(rings: NormalizedRing[], x: number, y: number): boolean {
  for (const r of rings) {
    if (!pointInNumericRing(r.outer, x, y)) continue;
    let hole = false;
    for (const h of r.holes) {
      if (pointInNumericRing(h, x, y)) {
        hole = true;
        break;
      }
    }
    if (!hole) return true;
  }
  return false;
}

const KM_PER_DEG = 111.195;

/** Sample the union of alive station hiding zones (clipped to the circular or polygonal board). */
export function buildOrganicGeometry(opts: OrganicOptions): OrganicGeometry {
  return buildGeometryForZones(opts, opts.alive);
}

/** The area actually cut away: eliminated stations' zones minus any zone still open around an alive station. */
export function buildCutGeometry(opts: OrganicOptions): OrganicGeometry {
  const dead = opts.stations.map((_s, i) => !opts.alive[i]);
  return buildGeometryForZones(opts, dead, opts.alive);
}

function buildGeometryForZones(opts: OrganicOptions, include: ArrayLike<boolean | number>, subtract?: ArrayLike<boolean | number>): OrganicGeometry {
  const boundary = opts.boundary?.length ? opts.boundary : undefined;
  const bounds = opts.bounds ?? (boundary ? padBounds(boundaryBounds(boundary), 0.03) : boundsFor(opts.center, opts.radiusKm ?? 2.5));
  const widthKm = Math.max(0.05, (bounds.east - bounds.west) * KM_PER_DEG * Math.cos((opts.center.lat * Math.PI) / 180));
  const heightKm = Math.max(0.05, (bounds.north - bounds.south) * KM_PER_DEG);
  const zoneKm = opts.zoneRadiusM / 1000;
  const baseU = 384;
  const rAtBase = (zoneKm / Math.max(widthKm, heightKm)) * baseU;
  let U = baseU;
  if (rAtBase > 0 && rAtBase < 3.2) {
    U = Math.min(768, Math.max(baseU, Math.ceil((baseU * 3.2) / rAtBase)));
    U = U % 2 === 0 ? U : U + 1;
  }
  const rx = (zoneKm / widthKm) * U;
  const ry = (zoneKm / heightKm) * U;
  const toX = (lng: number) => ((lng - bounds.west) / (bounds.east - bounds.west)) * U;
  const toY = (lat: number) => ((bounds.north - lat) / (bounds.north - bounds.south)) * U;

  const normBoundary = boundary ? normalizedBoundary(boundary, bounds, U) : undefined;
  const circleCx = toX(opts.center.lng);
  const circleCy = toY(opts.center.lat);
  const radius = opts.radiusKm ?? 2.5;
  const circleRx = (radius / widthKm) * U - 0.75;
  const circleRy = (radius / heightKm) * U - 0.75;

  const boardMask = new Uint8Array(U * U);
  const inside = new Uint8Array(U * U);
  let insideBoard = 0;
  for (let py = 0; py < U; py++) {
    const y = py + 0.5;
    for (let px = 0; px < U; px++) {
      const x = px + 0.5;
      const inBoard = normBoundary
        ? pointInNumericBoundary(normBoundary, x, y)
        : ((x - circleCx) / circleRx) ** 2 + ((y - circleCy) / circleRy) ** 2 <= 1;
      if (inBoard) {
        boardMask[py * U + px] = 1;
        insideBoard++;
      }
    }
  }
  // Mark each zone's bounding box instead of testing every zone against every grid cell.
  // This keeps geometry fast on bus-stop-heavy boards (thousands of stations).
  let covered = 0;
  for (let i = 0; i < opts.stations.length; i++) {
    if (!include[i]) continue;
    const s = opts.stations[i];
    const zx = toX(s.lng);
    const zy = toY(s.lat);
    const x0 = Math.max(0, Math.floor(zx - rx));
    const x1 = Math.min(U - 1, Math.ceil(zx + rx));
    const y0 = Math.max(0, Math.floor(zy - ry));
    const y1 = Math.min(U - 1, Math.ceil(zy + ry));
    for (let py = y0; py <= y1; py++) {
      const dy = (py + 0.5 - zy) / ry;
      const dy2 = dy * dy;
      if (dy2 > 1) continue;
      for (let px = x0; px <= x1; px++) {
        const idx = py * U + px;
        if (inside[idx] || !boardMask[idx]) continue;
        const dx = (px + 0.5 - zx) / rx;
        if (dx * dx + dy2 <= 1) {
          inside[idx] = 1;
          covered++;
        }
      }
    }
  }
  if (subtract) {
    // Remove any cell still covered by a subtracted zone (e.g. alive zones in the cut area).
    for (let i = 0; i < opts.stations.length; i++) {
      if (!subtract[i]) continue;
      const s = opts.stations[i];
      const zx = toX(s.lng);
      const zy = toY(s.lat);
      const x0 = Math.max(0, Math.floor(zx - rx));
      const x1 = Math.min(U - 1, Math.ceil(zx + rx));
      const y0 = Math.max(0, Math.floor(zy - ry));
      const y1 = Math.min(U - 1, Math.ceil(zy + ry));
      for (let py = y0; py <= y1; py++) {
        const dy = (py + 0.5 - zy) / ry;
        const dy2 = dy * dy;
        if (dy2 > 1) continue;
        for (let px = x0; px <= x1; px++) {
          const idx = py * U + px;
          if (!inside[idx]) continue;
          const dx = (px + 0.5 - zx) / rx;
          if (dx * dx + dy2 <= 1) {
            inside[idx] = 0;
            covered--;
          }
        }
      }
    }
  }
  const coverage = insideBoard > 0 ? covered / insideBoard : 0;
  const rings = extractContours(inside, U).map((r) => chaikin(r, 2));
  return { rings, coverage, grid: U, bounds, widthKm, heightKm, hasBoundary: !!boundary };
}

export interface ImpossibleAreaOptions {
  bounds: Bounds;
  center: LatLng;
  radiusKm?: number;
  boundary?: BoundaryRing[];
  /** Row-major 1 = possible / 0 = impossible raster grid for complex rules (areaGrid × areaGrid). */
  possibleArea?: ArrayLike<number>;
  areaGrid?: number;
  /** Exact simple rules (radar circle / thermometer half-plane / coordinate band). */
  areaOps?: AreaOp[];
}

/**
 * Turn the persisted impossible-area state into smooth vector rings clipped to the board.
 * Simple rules (radar/thermometer/coordinate bands) are evaluated analytically on a
 * 1024×1024 grid, so circles and straight cut lines stay smooth instead of blocky.
 */
export function buildImpossibleAreaRings(opts: ImpossibleAreaOptions): { rings: Ring[]; grid: number } {
  const U = 1024;
  const { bounds } = opts;
  const ops = opts.areaOps ?? [];
  const G = Math.max(1, Math.floor(opts.areaGrid ?? 1));
  const possible = opts.possibleArea;
  const hasBaseMask = !!possible && possible.length >= G * G;
  let hasBaseImpossible = false;
  if (hasBaseMask) {
    for (let i = 0; i < G * G; i++) {
      if (!possible![i]) {
        hasBaseImpossible = true;
        break;
      }
    }
  }
  if (!ops.length && !hasBaseImpossible) return { rings: [], grid: U };

  const boundary = opts.boundary?.length ? opts.boundary : undefined;
  const widthKm = Math.max(0.05, (bounds.east - bounds.west) * KM_PER_DEG * Math.cos((opts.center.lat * Math.PI) / 180));
  const heightKm = Math.max(0.05, (bounds.north - bounds.south) * KM_PER_DEG);
  const toX = (lng: number) => ((lng - bounds.west) / (bounds.east - bounds.west)) * U;
  const toY = (lat: number) => ((bounds.north - lat) / (bounds.north - bounds.south)) * U;
  const kmX = widthKm / U;
  const kmY = heightKm / U;

  type RadarOp = { cx: number; cy: number; rx: number; ry: number; keepInside: boolean };
  type ThermoOp = { fx: number; fy: number; tx: number; ty: number; keepHotter: boolean };
  type CoordOp = { axis: "lat" | "lng"; floor: number; same: boolean };
  const radarOps: RadarOp[] = [];
  const thermoOps: ThermoOp[] = [];
  const coordOps: CoordOp[] = [];
  for (const op of ops) {
    if (op.kind === "radar") {
      const rKm = op.radiusM / 1000;
      radarOps.push({
        cx: toX(op.center.lng),
        cy: toY(op.center.lat),
        rx: Math.max(1e-6, (rKm / widthKm) * U),
        ry: Math.max(1e-6, (rKm / heightKm) * U),
        keepInside: op.keepInside,
      });
    } else if (op.kind === "thermometer") {
      thermoOps.push({
        fx: toX(op.from.lng),
        fy: toY(op.from.lat),
        tx: toX(op.to.lng),
        ty: toY(op.to.lat),
        keepHotter: op.keepHotter,
      });
    } else {
      coordOps.push({ axis: op.axis, floor: op.floor, same: op.same });
    }
  }

  // Board mask: scanline fill for polygons (fast for U=1024), ellipse fill for circles.
  const boardMask = new Uint8Array(U * U);
  if (boundary) {
    const edges: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    const addRing = (ring: LatLng[]) => {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const x1 = toX(a.lng);
        const y1 = toY(a.lat);
        const x2 = toX(b.lng);
        const y2 = toY(b.lat);
        if (y1 === y2) continue;
        edges.push({ x1, y1, x2, y2 });
      }
    };
    for (const r of boundary) {
      addRing(r.outer);
      for (const h of r.holes) addRing(h);
    }
    for (let py = 0; py < U; py++) {
      const y = py + 0.5;
      const xs: number[] = [];
      for (const e of edges) {
        if (e.y1 > y !== e.y2 > y) xs.push(e.x1 + ((y - e.y1) * (e.x2 - e.x1)) / (e.y2 - e.y1));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const start = Math.max(0, Math.ceil(xs[k] - 0.5));
        const end = Math.min(U - 1, Math.floor(xs[k + 1] - 0.5));
        const row = py * U;
        for (let px = start; px <= end; px++) boardMask[row + px] = 1;
      }
    }
  } else {
    const cx = toX(opts.center.lng);
    const cy = toY(opts.center.lat);
    const radius = opts.radiusKm ?? 2.5;
    const rx = (radius / widthKm) * U - 0.75;
    const ry = (radius / heightKm) * U - 0.75;
    for (let py = 0; py < U; py++) {
      const dy = (py + 0.5 - cy) / ry;
      if (Math.abs(dy) > 1) continue;
      const half = rx * Math.sqrt(Math.max(0, 1 - dy * dy));
      const start = Math.max(0, Math.ceil(cx - half - 0.5));
      const end = Math.min(U - 1, Math.floor(cx + half - 0.5));
      const row = py * U;
      for (let px = start; px <= end; px++) boardMask[row + px] = 1;
    }
  }

  const cut = new Uint8Array(U * U);
  let any = false;
  const hasOps = radarOps.length + thermoOps.length + coordOps.length > 0;
  for (let py = 0; py < U; py++) {
    const y = py + 0.5;
    const lat = bounds.north - (y / U) * (bounds.north - bounds.south);
    const gy = hasBaseMask ? Math.min(G - 1, Math.floor((y / U) * G)) : 0;
    const row = py * U;
    for (let px = 0; px < U; px++) {
      const idx = row + px;
      if (!boardMask[idx]) continue;
      const x = px + 0.5;
      let keep = true;
      if (hasBaseMask) {
        const gx = Math.min(G - 1, Math.floor((x / U) * G));
        if (!possible![gy * G + gx]) keep = false;
      }
      if (keep && hasOps) {
        for (const op of radarOps) {
          const dx = (x - op.cx) / op.rx;
          const dy = (y - op.cy) / op.ry;
          if ((dx * dx + dy * dy <= 1) !== op.keepInside) {
            keep = false;
            break;
          }
        }
        if (keep) {
          for (const op of thermoOps) {
            const fromDx = (x - op.fx) * kmX;
            const fromDy = (y - op.fy) * kmY;
            const toDx = (x - op.tx) * kmX;
            const toDy = (y - op.ty) * kmY;
            const hotter = Math.sqrt(toDx * toDx + toDy * toDy) <= Math.sqrt(fromDx * fromDx + fromDy * fromDy) + 0.001;
            if (hotter !== op.keepHotter) {
              keep = false;
              break;
            }
          }
        }
        if (keep) {
          const lng = bounds.west + (x / U) * (bounds.east - bounds.west);
          for (const op of coordOps) {
            const v = op.axis === "lat" ? lat : lng;
            if ((Math.floor(v) === op.floor) !== op.same) {
              keep = false;
              break;
            }
          }
        }
      }
      if (!keep) {
        cut[idx] = 1;
        any = true;
      }
    }
  }
  if (!any) return { rings: [], grid: U };
  return { rings: extractContours(cut, U).map((r) => chaikin(r, 2)), grid: U };
}

/**
 * Draw the organic board overlay: bright union of possible hiding zones clipped to the
 * circular or polygonal board, dark chopped area with a subtle diagonal hatch, smooth ink
 * outlines, and a crisp board edge.
 */
export function renderOrganicBoard(opts: OrganicOptions): OrganicRenderResult {
  const geo = buildOrganicGeometry(opts);
  const { rings, coverage, grid: U, bounds, widthKm, heightKm } = geo;
  const boundary = opts.boundary?.length ? opts.boundary : undefined;
  const fullCoverage = coverage >= 0.992;
  const deadAlive = opts.stations.map((_s, i) => !opts.alive[i]);
  const deadRings = deadAlive.some(Boolean) ? buildOrganicGeometry({ ...opts, alive: deadAlive }).rings : [];
  const cutRings = opts.noCanvas ? buildCutGeometry(opts).rings : [];
  if (opts.noCanvas) {
    return { dataUrl: "", coveragePct: coverage * 100, fullCoverage, rings, deadRings, cutRings, grid: U };
  }
  const Pw = 1280;
  const Ph = Math.max(360, Math.min(1600, Math.round((Pw * heightKm) / widthKm)));
  const canvas = document.createElement("canvas");
  canvas.width = Pw;
  canvas.height = Ph;
  const ctx = canvas.getContext("2d");
  if (!ctx) return { dataUrl: "", coveragePct: coverage * 100, fullCoverage, rings, deadRings, cutRings, grid: U };
  const sx = Pw / U;
  const sy = Ph / U;

  const toCanvas = (p: LatLng): [number, number] => [
    ((p.lng - bounds.west) / (bounds.east - bounds.west)) * Pw,
    ((bounds.north - p.lat) / (bounds.north - bounds.south)) * Ph,
  ];

  const addBoardSubpaths = (path: Path2D) => {
    if (boundary) {
      for (const r of boundary) {
        const outer = r.outer.map(toCanvas);
        if (outer.length) {
          path.moveTo(outer[0][0], outer[0][1]);
          for (let i = 1; i < outer.length; i++) path.lineTo(outer[i][0], outer[i][1]);
          path.closePath();
        }
        for (const h of r.holes) {
          if (!h.length) continue;
          const hole = h.map(toCanvas);
          path.moveTo(hole[0][0], hole[0][1]);
          for (let i = 1; i < hole.length; i++) path.lineTo(hole[i][0], hole[i][1]);
          path.closePath();
        }
      }
    } else {
      const cx = ((opts.center.lng - bounds.west) / (bounds.east - bounds.west)) * Pw;
      const cy = ((bounds.north - opts.center.lat) / (bounds.north - bounds.south)) * Ph;
      const rxPx = ((opts.radiusKm ?? 2.5) / widthKm) * Pw - 3;
      const ryPx = ((opts.radiusKm ?? 2.5) / heightKm) * Ph - 3;
      path.ellipse(cx, cy, Math.max(1, rxPx), Math.max(1, ryPx), 0, 0, Math.PI * 2);
    }
  };

  const addRings = (path: Path2D) => {
    for (const ring of rings) {
      if (!ring.length) continue;
      path.moveTo(ring[0][0] * sx, ring[0][1] * sy);
      for (let i = 1; i < ring.length; i++) path.lineTo(ring[i][0] * sx, ring[i][1] * sy);
      path.closePath();
    }
  };

  const remaining = new Path2D();
  addRings(remaining);
  const boardPath = new Path2D();
  addBoardSubpaths(boardPath);

  ctx.clearRect(0, 0, Pw, Ph);

  if (boundary) {
    // City-boundary boards: keep the board lightly tinted, draw alive station zones in lime and
    // eliminated stations' zones as dark hatched blobs. This reads much better at city scale
    // than darkening the whole city when only a few small 400 m zones exist.
    const hasDead = deadRings.length > 0;
    const deadPath = new Path2D();
    for (const ring of deadRings) {
      if (!ring.length) continue;
      deadPath.moveTo(ring[0][0] * sx, ring[0][1] * sy);
      for (let i = 1; i < ring.length; i++) deadPath.lineTo(ring[i][0] * sx, ring[i][1] * sy);
      deadPath.closePath();
    }
    // Light playable-board tint
    ctx.fillStyle = fullCoverage ? "rgba(202, 242, 96, 0.60)" : "rgba(202, 242, 96, 0.15)";
    ctx.fill(boardPath, "evenodd");
    if (!fullCoverage) {
      // Chopped zones (stations eliminated by answers)
      if (deadRings.length) {
        ctx.fillStyle = "rgba(12, 19, 35, 0.54)";
        ctx.fill(deadPath, "evenodd");
        const hatch = document.createElement("canvas");
        hatch.width = 14;
        hatch.height = 14;
        const hctx = hatch.getContext("2d");
        if (hctx) {
          hctx.strokeStyle = "rgba(255,255,255,0.10)";
          hctx.lineWidth = 1.6;
          hctx.beginPath();
          hctx.moveTo(-2, 16);
          hctx.lineTo(16, -2);
          hctx.moveTo(2, 20);
          hctx.lineTo(20, 2);
          hctx.stroke();
          const pattern = ctx.createPattern(hatch, "repeat");
          if (pattern) {
            ctx.save();
            ctx.clip(deadPath, "evenodd");
            ctx.fillStyle = pattern;
            ctx.fillRect(0, 0, Pw, Ph);
            ctx.restore();
          }
        }
        ctx.strokeStyle = "rgba(18, 24, 38, 0.75)";
        ctx.lineWidth = 2.4;
        ctx.lineJoin = "round";
        ctx.stroke(deadPath);
      }
      // Alive possible zones
      ctx.fillStyle = "rgba(202, 242, 96, 0.66)";
      ctx.fill(remaining, "evenodd");
      if (rings.length) {
        ctx.strokeStyle = "rgba(18, 24, 38, 0.92)";
        ctx.lineWidth = 3.2;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.stroke(remaining);
      }
    }
    // Crisp board outline
    ctx.strokeStyle = "#121826";
    ctx.lineWidth = 4.5;
    ctx.lineJoin = "round";
    ctx.stroke(boardPath);
    return { dataUrl: canvas.toDataURL("image/png"), coveragePct: coverage * 100, fullCoverage, rings, deadRings, cutRings, grid: U };
  }

  if (fullCoverage) {
    ctx.fillStyle = "rgba(202, 242, 96, 0.60)";
    ctx.fill(boardPath, "evenodd");
  } else {
    // Lime possible zones
    ctx.fillStyle = "rgba(202, 242, 96, 0.60)";
    ctx.fill(remaining, "evenodd");
    // Dark chopped area = board minus remaining zones
    const chopped = new Path2D();
    addBoardSubpaths(chopped);
    addRings(chopped);
    ctx.fillStyle = "rgba(12, 19, 35, 0.58)";
    ctx.fill(chopped, "evenodd");
    // Subtle diagonal hatch over the chopped area
    const hatch = document.createElement("canvas");
    hatch.width = 14;
    hatch.height = 14;
    const hctx = hatch.getContext("2d");
    if (hctx) {
      hctx.strokeStyle = "rgba(255,255,255,0.085)";
      hctx.lineWidth = 1.6;
      hctx.beginPath();
      hctx.moveTo(-2, 16);
      hctx.lineTo(16, -2);
      hctx.moveTo(2, 20);
      hctx.lineTo(20, 2);
      hctx.stroke();
      const pattern = ctx.createPattern(hatch, "repeat");
      if (pattern) {
        ctx.save();
        ctx.clip(chopped, "evenodd");
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, Pw, Ph);
        ctx.restore();
      }
    }
    if (rings.length) {
      ctx.strokeStyle = "rgba(18, 24, 38, 0.92)";
      ctx.lineWidth = 3.2;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.stroke(remaining);
    }
  }

  // Board edge
  ctx.strokeStyle = "#121826";
  ctx.lineWidth = 4.5;
  ctx.lineJoin = "round";
  ctx.stroke(boardPath);
  if (!boundary) {
    const cx = ((opts.center.lng - bounds.west) / (bounds.east - bounds.west)) * Pw;
    const cy = ((bounds.north - opts.center.lat) / (bounds.north - bounds.south)) * Ph;
    const rxPx = ((opts.radiusKm ?? 2.5) / widthKm) * Pw;
    const ryPx = ((opts.radiusKm ?? 2.5) / heightKm) * Ph;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rxPx + 2, ryPx + 2, 0, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 253, 248, 0.5)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  return { dataUrl: canvas.toDataURL("image/png"), coveragePct: coverage * 100, fullCoverage, rings, deadRings, cutRings, grid: U };
}

export function aliveFromMask(maskBase64: string): Uint8Array {
  return decodeMask(maskBase64);
}
