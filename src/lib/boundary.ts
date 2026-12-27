import type { Bounds, GameSize, LatLng } from "../types";
import { haversineMeters } from "./geo";

export interface BoundaryRing {
  /** Outer ring (open list of vertices; the ring is implicitly closed). */
  outer: LatLng[];
  /** Enclaves cut out of the outer ring. */
  holes: LatLng[][];
}

export interface CityBoundary {
  rings: BoundaryRing[];
  bounds: Bounds;
  areaKm2: number;
}

export interface BoundaryMember {
  type?: string;
  role?: string;
  geometry?: Array<{ lat?: number; lon?: number }>;
}

const KM_PER_DEG_LAT = 111.195;
const SQ_KM_PER_SQ_MI = 2.589988110336;

function coordKey(p: LatLng): string {
  return `${p.lat.toFixed(7)},${p.lng.toFixed(7)}`;
}

function samePoint(a: LatLng, b: LatLng): boolean {
  return Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lng - b.lng) < 1e-9;
}

/** Join OSM way segments end-to-end into closed rings. Open leftovers are discarded. */
export function stitchWays(waysIn: LatLng[][]): LatLng[][] {
  const closed: LatLng[][] = [];
  const open: LatLng[][] = [];
  for (const w of waysIn) {
    const pts: LatLng[] = [];
    for (const p of w) {
      if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue;
      if (!pts.length || !samePoint(pts[pts.length - 1], p)) pts.push(p);
    }
    if (pts.length < 2) continue;
    if (pts.length >= 4 && samePoint(pts[0], pts[pts.length - 1])) closed.push(pts.slice(0, -1));
    else open.push(pts);
  }
  const rings = [...closed];
  const remaining = [...open];
  while (remaining.length) {
    let ring = remaining.shift()!;
    let guard = 0;
    while (!samePoint(ring[0], ring[ring.length - 1]) && guard++ < 10000) {
      const endKey = coordKey(ring[ring.length - 1]);
      const startKey = coordKey(ring[0]);
      let found = -1;
      let mode: "append" | "appendRev" | "prepend" | "prependRev" | null = null;
      for (let i = 0; i < remaining.length; i++) {
        const w = remaining[i];
        const ws = coordKey(w[0]);
        const we = coordKey(w[w.length - 1]);
        if (ws === endKey) {
          found = i;
          mode = "append";
          break;
        }
        if (we === endKey) {
          found = i;
          mode = "appendRev";
          break;
        }
        if (we === startKey) {
          found = i;
          mode = "prepend";
          break;
        }
        if (ws === startKey) {
          found = i;
          mode = "prependRev";
          break;
        }
      }
      if (found < 0 || !mode) break;
      const w = remaining.splice(found, 1)[0];
      if (mode === "append") ring = ring.concat(w.slice(1));
      else if (mode === "appendRev") ring = ring.concat([...w].reverse().slice(1));
      else if (mode === "prepend") ring = w.slice(0, -1).concat(ring);
      else ring = [...w].reverse().slice(0, -1).concat(ring);
    }
    if (ring.length >= 4 && samePoint(ring[0], ring[ring.length - 1])) {
      ring.pop();
      rings.push(ring);
    }
  }
  return rings;
}

/** Signed shoelace area in km² using a local equirectangular projection. */
export function ringSignedAreaKm2(ring: LatLng[], refLat: number): number {
  if (ring.length < 3) return 0;
  const kx = KM_PER_DEG_LAT * Math.cos((refLat * Math.PI) / 180);
  const ky = KM_PER_DEG_LAT;
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum += a.lng * kx * (b.lat * ky) - b.lng * kx * (a.lat * ky);
  }
  return sum / 2;
}

export function ringAreaKm2(ring: LatLng[], refLat?: number): number {
  const lat0 = refLat ?? ring.reduce((s, p) => s + p.lat, 0) / Math.max(1, ring.length);
  return Math.abs(ringSignedAreaKm2(ring, lat0));
}

export function ringCentroid(ring: LatLng[]): LatLng {
  let lat = 0;
  let lng = 0;
  for (const p of ring) {
    lat += p.lat;
    lng += p.lng;
  }
  return { lat: lat / Math.max(1, ring.length), lng: lng / Math.max(1, ring.length) };
}

/** Ray-casting point-in-polygon (lat = y, lng = x). */
export function pointInRing(ring: LatLng[], p: LatLng): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].lng;
    const yi = ring[i].lat;
    const xj = ring[j].lng;
    const yj = ring[j].lat;
    const intersect = yi > p.lat !== yj > p.lat && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInBoundary(rings: BoundaryRing[], p: LatLng): boolean {
  for (const r of rings) {
    if (!pointInRing(r.outer, p)) continue;
    let inHole = false;
    for (const h of r.holes) {
      if (pointInRing(h, p)) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

export function boundaryBounds(rings: BoundaryRing[]): Bounds {
  let south = 90;
  let north = -90;
  let west = 180;
  let east = -180;
  for (const r of rings) {
    for (const p of r.outer) {
      if (p.lat < south) south = p.lat;
      if (p.lat > north) north = p.lat;
      if (p.lng < west) west = p.lng;
      if (p.lng > east) east = p.lng;
    }
  }
  return { south, west, north, east };
}

export function padBounds(b: Bounds, frac = 0.03): Bounds {
  const padLat = Math.max(0.001, (b.north - b.south) * frac);
  const padLng = Math.max(0.001, (b.east - b.west) * frac);
  return { south: b.south - padLat, north: b.north + padLat, west: b.west - padLng, east: b.east + padLng };
}

export function boundaryAreaKm2(rings: BoundaryRing[]): number {
  if (!rings.length) return 0;
  const refLat = (boundaryBounds(rings).north + boundaryBounds(rings).south) / 2;
  let total = 0;
  for (const r of rings) {
    total += Math.abs(ringSignedAreaKm2(r.outer, refLat));
    for (const h of r.holes) total -= Math.abs(ringSignedAreaKm2(h, refLat));
  }
  return Math.max(0, total);
}

export function sqMiFromSqKm(km2: number): number {
  return km2 / SQ_KM_PER_SQ_MI;
}

function perpendicularDistance(p: LatLng, a: LatLng, b: LatLng): number {
  const dx = b.lng - a.lng;
  const dy = b.lat - a.lat;
  if (dx === 0 && dy === 0) return Math.hypot(p.lng - a.lng, p.lat - a.lat);
  const t = ((p.lng - a.lng) * dx + (p.lat - a.lat) * dy) / (dx * dx + dy * dy);
  const tc = Math.max(0, Math.min(1, t));
  return Math.hypot(p.lng - (a.lng + tc * dx), p.lat - (a.lat + tc * dy));
}

function simplifyChain(points: LatLng[], tolerance: number): LatLng[] {
  if (points.length <= 2) return points;
  let maxDist = 0;
  let index = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicularDistance(points[i], points[0], points[points.length - 1]);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist <= tolerance) return [points[0], points[points.length - 1]];
  const left = simplifyChain(points.slice(0, index + 1), tolerance);
  const right = simplifyChain(points.slice(index), tolerance);
  return left.slice(0, -1).concat(right);
}

/** Douglas–Peucker simplification for a closed ring. */
export function simplifyRing(ring: LatLng[], tolerance = 0.00015): LatLng[] {
  if (ring.length <= 8) return ring;
  // Split the loop at the vertex farthest from the first vertex.
  let farIdx = 1;
  let farDist = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = (ring[i].lat - ring[0].lat) ** 2 + (ring[i].lng - ring[0].lng) ** 2;
    if (d > farDist) {
      farDist = d;
      farIdx = i;
    }
  }
  const chainA = ring.slice(0, farIdx + 1);
  const chainB = ring.slice(farIdx).concat([ring[0]]);
  const a = simplifyChain(chainA, tolerance);
  const b = simplifyChain(chainB, tolerance);
  const out = a.slice(0, -1).concat(b.slice(0, -1));
  return out.length >= 3 ? out : ring;
}

/**
 * Build a playable city boundary from an OSM relation's members (`out geom`).
 * Keeps the main outer ring(s) near the city centre and drops remote islands/exclaves
 * (e.g. San Francisco's Farallon Islands, Tokyo's Ogasawara islands), which would
 * otherwise blow up the map bounds without adding playable stations.
 */
export function boundaryFromRelation(members: BoundaryMember[], centerHint: LatLng): CityBoundary | null {
  const outerWays: LatLng[][] = [];
  const innerWays: LatLng[][] = [];
  for (const m of members) {
    if (m.type !== "way" || !Array.isArray(m.geometry)) continue;
    const pts: LatLng[] = [];
    for (const g of m.geometry) {
      if (typeof g.lat === "number" && typeof g.lon === "number") pts.push({ lat: g.lat, lng: g.lon });
    }
    if (pts.length < 2) continue;
    if (m.role === "inner") innerWays.push(pts);
    else outerWays.push(pts);
  }
  const outerRings = stitchWays(outerWays)
    .map((r) => simplifyRing(r))
    .filter((r) => r.length >= 3);
  if (!outerRings.length) return null;
  const innerRings = stitchWays(innerWays)
    .map((r) => simplifyRing(r))
    .filter((r) => r.length >= 3);

  const refLat = centerHint.lat;
  const withArea = outerRings.map((outer) => ({ outer, area: Math.abs(ringSignedAreaKm2(outer, refLat)) }));
  const largestArea = Math.max(...withArea.map((x) => x.area));
  const equivalentRadiusKm = Math.sqrt(largestArea / Math.PI);
  const maxDistanceKm = Math.max(35, 2.5 * equivalentRadiusKm);
  const keptOuters = withArea
    .filter((x) => x.area >= largestArea * 0.005 && haversineMeters(ringCentroid(x.outer), centerHint) / 1000 <= maxDistanceKm)
    .sort((a, b) => b.area - a.area);
  const outers = keptOuters.length ? keptOuters : [withArea.sort((a, b) => b.area - a.area)[0]];
  const rings: BoundaryRing[] = outers.map((o) => ({ outer: o.outer, holes: [] }));

  for (const hole of innerRings) {
    const testPoint = hole[0];
    // Attach the hole to the smallest outer ring that contains it.
    let bestIdx = -1;
    let bestArea = Infinity;
    for (let i = 0; i < rings.length; i++) {
      if (pointInRing(rings[i].outer, testPoint)) {
        const a = ringAreaKm2(rings[i].outer, refLat);
        if (a < bestArea) {
          bestArea = a;
          bestIdx = i;
        }
      }
    }
    if (bestIdx >= 0) rings[bestIdx].holes.push(hole);
  }

  return { rings, bounds: boundaryBounds(rings), areaKm2: boundaryAreaKm2(rings) };
}

function rawRelationRings(members: BoundaryMember[]): LatLng[][] {
  const outerWays: LatLng[][] = [];
  const innerWays: LatLng[][] = [];
  for (const m of members) {
    if (m.type !== "way" || !Array.isArray(m.geometry)) continue;
    const pts: LatLng[] = [];
    for (const g of m.geometry) {
      if (typeof g.lat === "number" && typeof g.lon === "number") pts.push({ lat: g.lat, lng: g.lon });
    }
    if (pts.length < 2) continue;
    if (m.role === "inner") innerWays.push(pts);
    else outerWays.push(pts);
  }
  return [...stitchWays(outerWays), ...stitchWays(innerWays)];
}

/**
 * Dissolve several neighbouring OSM boundary relations into one clean outer boundary.
 * Shared edges (including town holes that border an included town) appear twice and cancel,
 * so the result has no internal city-border lines. Remaining loops are classified as outer
 * rings or holes by nesting depth and simplified once.
 */
export function unionBoundaryFromRelations(memberLists: BoundaryMember[][], centerHint: LatLng): CityBoundary | null {
  const coords = new Map<string, LatLng>();
  const edgeCounts = new Map<string, { a: string; b: string; count: number }>();
  const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const addEdge = (a: LatLng, b: LatLng) => {
    if (samePoint(a, b)) return;
    const ka = coordKey(a);
    const kb = coordKey(b);
    if (ka === kb) return;
    coords.set(ka, a);
    coords.set(kb, b);
    const key = edgeKey(ka, kb);
    const existing = edgeCounts.get(key);
    if (existing) existing.count += 1;
    else edgeCounts.set(key, { a: ka, b: kb, count: 1 });
  };
  for (const members of memberLists) {
    for (const ring of rawRelationRings(members)) {
      for (let i = 0; i < ring.length; i++) addEdge(ring[i], ring[(i + 1) % ring.length]);
    }
  }

  // Keep only edges that belong to an odd number of input rings (unshared boundary edges).
  const adj = new Map<string, string[]>();
  const link = (a: string, b: string) => {
    const list = adj.get(a);
    if (list) list.push(b);
    else adj.set(a, [b]);
  };
  for (const [key, e] of edgeCounts) {
    if (e.count % 2 === 0) continue;
    void key;
    link(e.a, e.b);
    link(e.b, e.a);
  }

  const used = new Set<string>();
  const loops: LatLng[][] = [];
  for (const [start, nbrs] of adj) {
    for (const first of nbrs) {
      const startKey = edgeKey(start, first);
      if (used.has(startKey)) continue;
      used.add(startKey);
      const loop: LatLng[] = [coords.get(start)!];
      let prev = start;
      let cur = first;
      let guard = 0;
      while (cur !== start && guard++ < 1_000_000) {
        loop.push(coords.get(cur)!);
        const nexts = (adj.get(cur) ?? []).filter((n) => n !== prev && !used.has(edgeKey(cur, n)));
        const next = nexts.find((n) => n === start) ?? nexts[0];
        if (!next) break;
        used.add(edgeKey(cur, next));
        prev = cur;
        cur = next;
      }
      if (cur === start && loop.length >= 3) loops.push(loop);
    }
  }
  if (!loops.length) return null;

  const refLat = centerHint.lat;
  const sorted = loops
    .map((loop) => simplifyRing(loop))
    .filter((loop) => loop.length >= 3)
    .map((ring) => ({ ring, area: ringAreaKm2(ring, refLat) }))
    .filter((l) => l.area > 1e-12)
    .sort((a, b) => b.area - a.area);
  if (!sorted.length) return null;

  const samplePoints = (ring: LatLng[]): LatLng[] => {
    const n = ring.length;
    const count = Math.min(9, n);
    const pts: LatLng[] = [];
    for (let k = 0; k < count; k++) {
      const i = Math.floor(((k + 0.5) * n) / count) % n;
      const a = ring[i];
      const b = ring[(i + 1) % n];
      pts.push({ lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 });
    }
    return pts;
  };
  const containsLoop = (outer: LatLng[], inner: LatLng[]): boolean => {
    const pts = samplePoints(inner);
    let inside = 0;
    for (const p of pts) if (pointInRing(outer, p)) inside++;
    return inside > pts.length / 2;
  };

  interface LoopEntry {
    idx: number;
    ring: LatLng[];
    area: number;
    depth: number;
    parent: number | null;
  }
  const entries: LoopEntry[] = [];
  for (const cur of sorted) {
    const containers = entries.filter((e) => containsLoop(e.ring, cur.ring));
    const depth = containers.length;
    const parent =
      depth % 2 === 1
        ? containers
            .filter((e) => e.depth === depth - 1)
            .sort((a, b) => a.area - b.area)[0]?.idx ?? null
        : null;
    entries.push({ idx: entries.length, ring: cur.ring, area: cur.area, depth, parent });
  }

  const outers = entries.filter((e) => e.depth % 2 === 0);
  if (!outers.length) return null;
  const largestArea = Math.max(...outers.map((e) => e.area));
  const equivalentRadiusKm = Math.sqrt(largestArea / Math.PI);
  const maxDistanceKm = Math.max(35, 2.5 * equivalentRadiusKm);
  let keptOuters = outers
    .filter((e) => e.area >= largestArea * 0.005 && haversineMeters(ringCentroid(e.ring), centerHint) / 1000 <= maxDistanceKm)
    .sort((a, b) => b.area - a.area);
  if (!keptOuters.length) keptOuters = [outers.sort((a, b) => b.area - a.area)[0]];

  const rings: BoundaryRing[] = keptOuters.map((e) => ({ outer: e.ring, holes: [] }));
  const outerIndex = new Map(keptOuters.map((e, i) => [e.idx, i]));
  for (const e of entries) {
    if (e.depth % 2 !== 1 || e.parent === null) continue;
    const target = outerIndex.get(e.parent);
    if (target === undefined) continue;
    // Drop tiny water/harbor holes; keep real enclaves (e.g. an excluded neighbouring town).
    if (e.area < entries[e.parent].area * 0.001) continue;
    rings[target].holes.push(e.ring);
  }
  return { rings, bounds: boundaryBounds(rings), areaKm2: boundaryAreaKm2(rings) };
}

/** Combine several OSM boundary relations (e.g. neighbouring towns) into one multi-polygon board. */
export function combineBoundaries(parts: CityBoundary[]): CityBoundary | null {
  const rings = parts.flatMap((p) => p.rings);
  if (!rings.length) return null;
  return { rings, bounds: boundaryBounds(rings), areaKm2: boundaryAreaKm2(rings) };
}

export interface SizeRecommendation {
  size: GameSize;
  areaBand: GameSize;
  stationBand: GameSize;
  areaSqMi: number;
  stationCount: number;
  /** True when the board meets the lower bound of the rulebook guidance for its size. */
  notes: string[];
}

const ORDER: GameSize[] = ["small", "medium", "large"];
function maxSize(a: GameSize, b: GameSize): GameSize {
  return ORDER[Math.max(ORDER.indexOf(a), ORDER.indexOf(b))];
}

/**
 * Rulebook guidance (Choosing Game Size → Choosing a Transit System):
 *   Small:  30–100 stations; 10–100 sq mi
 *   Medium: 100–500 stations; 100–1,000 sq mi
 *   Large:  500+ stations; 1,000+ sq mi
 * We band area and station count independently, then take the larger band so neither
 * dimension is under-scoped (a dense city with many stations upgrades; a sprawling city
 * with fewer stations also upgrades).
 */
export function recommendGameSize(areaSqMi: number, stationCount: number): SizeRecommendation {
  const areaBand: GameSize = areaSqMi >= 1000 ? "large" : areaSqMi >= 100 ? "medium" : "small";
  const stationBand: GameSize = stationCount >= 500 ? "large" : stationCount >= 100 ? "medium" : "small";
  const size = maxSize(areaBand, stationBand);
  const notes: string[] = [];
  if (stationCount < 30) notes.push(`Only ${stationCount} station${stationCount === 1 ? "" : "s"} inside the boundary — the rulebook suggests at least 30 stations for a Small game. Consider adding more transit types.`);
  if (areaSqMi < 10) notes.push("This boundary is under 10 sq mi, below the rulebook's Small-game guideline.");
  return { size, areaBand, stationBand, areaSqMi, stationCount, notes };
}
