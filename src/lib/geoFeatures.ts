import type { Bounds, LatLng } from "../types";
import { boundaryAreaKm2, boundaryFromRelation, padBounds, pointInBoundary, simplifyRing, type BoundaryMember, type BoundaryRing } from "./boundary";
import * as polygonClippingModule from "polygon-clipping";
import { fetchWithTimeout, runOverpass, type OverpassElement } from "./external";
import { boundsKey } from "./geo";
import { persistentClear, persistentGet, persistentSet, persistentSetMany } from "./persistentCache";

// ---------------------------------------------------------------------------
// Projection helpers
// ---------------------------------------------------------------------------
function projectPoint(p: LatLng): { x: number; y: number } {
  const kx = (Math.PI / 180) * 6371008.8 * Math.cos((p.lat * Math.PI) / 180);
  const ky = (Math.PI / 180) * 6371008.8;
  return { x: p.lng * kx, y: p.lat * ky };
}

/** Shortest distance from p to any path segment or point (meters, local equirectangular). */
export function distanceToPathsMeters(p: LatLng, paths: LatLng[][], points: LatLng[] = []): number {
  const { x: px, y: py } = projectPoint(p);
  const kx = (Math.PI / 180) * 6371008.8 * Math.cos((p.lat * Math.PI) / 180);
  const ky = (Math.PI / 180) * 6371008.8;
  let best = Infinity;
  const consider = (ax: number, ay: number, bx: number, by: number) => {
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const cx = ax + t * dx - px;
    const cy = ay + t * dy - py;
    const d2 = cx * cx + cy * cy;
    if (d2 < best) best = d2;
  };
  for (const pt of points) consider(pt.lng * kx, pt.lat * ky, pt.lng * kx, pt.lat * ky);
  for (const path of paths) {
    if (path.length === 1) {
      consider(path[0].lng * kx, path[0].lat * ky, path[0].lng * kx, path[0].lat * ky);
      continue;
    }
    for (let i = 0; i < path.length - 1; i++) {
      consider(path[i].lng * kx, path[i].lat * ky, path[i + 1].lng * kx, path[i + 1].lat * ky);
    }
  }
  return Number.isFinite(best) ? Math.sqrt(best) : Infinity;
}

function bboxStr(b: Bounds): string {
  return `${b.south.toFixed(5)},${b.west.toFixed(5)},${b.north.toFixed(5)},${b.east.toFixed(5)}`;
}

function coordsFromGeometry(geom: unknown): LatLng[] {
  if (!Array.isArray(geom)) return [];
  const out: LatLng[] = [];
  for (const g of geom as Array<{ lat?: unknown; lon?: unknown }>) {
    if (typeof g?.lat === "number" && typeof g?.lon === "number") out.push({ lat: g.lat, lng: g.lon });
  }
  return out;
}

type GeoMember = { type?: string; role?: string; geometry?: unknown; lat?: number; lon?: number };

function elementPathsAndPoints(el: OverpassElement): { paths: LatLng[][]; points: LatLng[] } {
  const paths: LatLng[][] = [];
  const points: LatLng[] = [];
  const record = el as unknown as { geometry?: unknown; members?: GeoMember[]; lat?: number; lon?: number };
  if (typeof record.lat === "number" && typeof record.lon === "number") {
    points.push({ lat: record.lat, lng: record.lon });
  }
  const geom = coordsFromGeometry(record.geometry);
  if (geom.length) paths.push(geom);
  for (const m of record.members ?? []) {
    if (m.type === "node" && typeof m.lat === "number" && typeof m.lon === "number") {
      points.push({ lat: m.lat, lng: m.lon });
    } else if (m.type === "way") {
      const g = coordsFromGeometry(m.geometry);
      if (g.length) paths.push(g);
    }
  }
  return { paths, points };
}

// ---------------------------------------------------------------------------
// Transit lines (OSM route relations)
// ---------------------------------------------------------------------------
export interface TransitLineFeature {
  id: string;
  name: string;
  kind: string;
  paths: LatLng[][];
  /** Stop positions (used to tell whether a line stops at a station). */
  points: LatLng[];
}

const transitLineCache = new Map<string, Promise<TransitLineFeature[]>>();

function parseTransitLines(elements: OverpassElement[]): TransitLineFeature[] {
  const groups = new Map<string, TransitLineFeature>();
  for (const el of elements) {
    if (el.type !== "relation" || typeof el.id !== "number") continue;
    const tags = el.tags ?? {};
    const route = (tags.route ?? "").toLowerCase();
    if (!route) continue;
    const name = tags.name || tags["name:en"] || tags.ref || `${route} line ${el.id}`;
    const baseName = (tags.name || tags["name:en"] || "").split(":")[0].trim();
    const key = `${route}|${tags.ref || baseName || el.id}`;
    let line = groups.get(key);
    if (!line) {
      line = { id: key, name: baseName || tags.ref || name, kind: route, paths: [], points: [] };
      groups.set(key, line);
    }
    const { paths, points } = elementPathsAndPoints(el);
    line.paths.push(...paths);
    line.points.push(...points);
  }
  return [...groups.values()].filter((l) => l.paths.length || l.points.length);
}

/** Fetch rail-bound transit lines (subway, light rail, tram, train, monorail, ferry), or buses if that's all there is. */
export async function fetchTransitLines(bounds: Bounds): Promise<TransitLineFeature[]> {
  const key = boundsKey(bounds);
  const existing = transitLineCache.get(key);
  if (existing) return existing;
  const saved = persistentGet<TransitLineFeature[]>("transitLines", key);
  if (Array.isArray(saved)) {
    const hit = Promise.resolve(saved);
    transitLineCache.set(key, hit);
    return hit;
  }
  const promise = (async () => {
    const bb = bboxStr(padBounds(bounds, 0.12));
    const railQuery = `[out:json][timeout:60];(rel["type"="route"]["route"~"^(subway|light_rail|tram|train|monorail|ferry)$"](${bb}););out geom;`;
    const railEls = await runOverpass(railQuery, 60_000, { nonEmpty: true });
    let lines = parseTransitLines(railEls);
    if (!lines.length) {
      const busQuery = `[out:json][timeout:40];(rel["type"="route"]["route"="bus"](${bb}););out geom;`;
      try {
        const busEls = await runOverpass(busQuery, 40_000, { nonEmpty: true });
        lines = parseTransitLines(busEls);
      } catch {
        lines = [];
      }
    }
    persistentSet("transitLines", key, lines, 4);
    return lines;
  })().catch((err) => {
    transitLineCache.delete(key);
    throw err;
  });
  transitLineCache.set(key, promise);
  return promise;
}

export function nearestTransitLine(lines: TransitLineFeature[], p: LatLng): { index: number; distanceM: number } {
  let bestIdx = -1;
  let best = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const d = distanceToPathsMeters(p, lines[i].paths, lines[i].points);
    if (d < best) {
      best = d;
      bestIdx = i;
    }
  }
  return { index: bestIdx, distanceM: best };
}

/** Does this line stop at (or pass right by) the given point? */
export function transitLineStopsAt(line: TransitLineFeature, p: LatLng, radiusM = 220): boolean {
  if (line.points.length) return distanceToPathsMeters(p, [], line.points) <= radiusM;
  return distanceToPathsMeters(p, line.paths) <= radiusM;
}

// ---------------------------------------------------------------------------
// Named bodies of water (OSM water polygons + river/canal lines)
// ---------------------------------------------------------------------------
export interface WaterBodyFeature {
  id: string;
  name: string;
  paths: LatLng[][];
  points: LatLng[];
}

const waterBodyCache = new Map<string, Promise<WaterBodyFeature[]>>();

export async function fetchWaterBodies(bounds: Bounds, major = false): Promise<WaterBodyFeature[]> {
  const key = `${boundsKey(bounds)}|${major ? "major" : "any"}`;
  const existing = waterBodyCache.get(key);
  if (existing) return existing;
  const saved = persistentGet<WaterBodyFeature[]>("waterBodies", key);
  if (Array.isArray(saved)) {
    const hit = Promise.resolve(saved);
    waterBodyCache.set(key, hit);
    return hit;
  }
  const promise = (async () => {
    const bb = bboxStr(padBounds(bounds, 0.25));
    const query = `[out:json][timeout:50];(
      nwr["natural"="water"]["name"](${bb});
      nwr["landuse"="reservoir"]["name"](${bb});
      nwr["waterway"="riverbank"]["name"](${bb});
      nwr["natural"="bay"]["name"](${bb});
      nwr["natural"="strait"]["name"](${bb});
      nwr["waterway"="river"]["name"](${bb});
      nwr["waterway"="canal"]["name"](${bb});
    );out geom;`;
    const elements = await runOverpass(query, 50_000, { nonEmpty: true });
    const groups = new Map<string, WaterBodyFeature>();
    for (const el of elements) {
      const tags = el.tags ?? {};
      const name = tags.name || tags["name:en"];
      if (!name) continue;
      const water = (tags.water ?? "").toLowerCase();
      const leisure = (tags.leisure ?? "").toLowerCase();
      const waterway = (tags.waterway ?? "").toLowerCase();
      const landuse = (tags.landuse ?? "").toLowerCase();
      if (leisure === "swimming_pool" || ["pool", "fountain", "reflecting_pool", "wading_basin"].includes(water)) continue;
      if (major && (waterway === "canal" || ["pond", "basin", "wastewater", "sewage"].includes(water) || landuse === "basin")) continue;
      const { paths, points } = elementPathsAndPoints(el);
      if (!paths.length && !points.length) continue;
      const k = name.trim().toLowerCase();
      let feature = groups.get(k);
      if (!feature) {
        feature = { id: `water:${k}`, name, paths: [], points: [] };
        groups.set(k, feature);
      }
      feature.paths.push(...paths);
      feature.points.push(...points);
    }
    const result = [...groups.values()];
    persistentSet("waterBodies", key, result, 6);
    return result;
  })().catch((err) => {
    waterBodyCache.delete(key);
    throw err;
  });
  waterBodyCache.set(key, promise);
  return promise;
}

export function nearestWaterBody(features: WaterBodyFeature[], p: LatLng): { index: number; distanceM: number } {
  let bestIdx = -1;
  let best = Infinity;
  for (let i = 0; i < features.length; i++) {
    const d = distanceToPathsMeters(p, features[i].paths, features[i].points);
    if (d < best) {
      best = d;
      bestIdx = i;
    }
  }
  return { index: bestIdx, distanceM: best };
}

// ---------------------------------------------------------------------------
// Landmasses (areas of land in one piece, not broken by waterways)
// ---------------------------------------------------------------------------
export interface LandmassFeature {
  id: string;
  name: string;
  rings: BoundaryRing[];
  areaKm2: number;
}

type PCRing = Array<[number, number]>;
type PCPolygon = PCRing[];
type PCMultiPolygon = PCPolygon[];
type PolygonClippingApi = {
  union: (geom: PCPolygon | PCMultiPolygon, ...geoms: Array<PCPolygon | PCMultiPolygon>) => PCMultiPolygon;
  difference: (geom: PCPolygon | PCMultiPolygon, ...geoms: Array<PCPolygon | PCMultiPolygon>) => PCMultiPolygon;
};
const pcModule = polygonClippingModule as unknown as { default?: PolygonClippingApi } & Partial<PolygonClippingApi>;
const pc: PolygonClippingApi = (pcModule.default ?? (pcModule as PolygonClippingApi));

const landmassCache = new Map<string, Promise<LandmassFeature[]>>();

function closePCRing(ring: LatLng[]): PCRing {
  const out: PCRing = ring.map((p) => [p.lng, p.lat]);
  if (out.length) {
    const first = out[0];
    const last = out[out.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) out.push([first[0], first[1]]);
  }
  return out;
}

function boundaryRingsToPolys(rings: BoundaryRing[]): PCPolygon[] {
  return rings.map((r) => [closePCRing(r.outer), ...r.holes.map(closePCRing)]);
}

function elementBoundaryRings(el: OverpassElement, center: LatLng): BoundaryRing[] {
  const rec = el as unknown as { geometry?: unknown; members?: BoundaryMember[] };
  if (el.type === "relation" && Array.isArray(rec.members)) {
    return boundaryFromRelation(rec.members, center)?.rings ?? [];
  }
  if (el.type === "way") {
    const pts = coordsFromGeometry(rec.geometry);
    if (pts.length < 4) return [];
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.abs(first.lat - last.lat) > 1e-9 || Math.abs(first.lng - last.lng) > 1e-9) return [];
    const ring = simplifyRing(pts.slice(0, -1));
    return ring.length >= 3 ? [{ outer: ring, holes: [] }] : [];
  }
  return [];
}

/** Turn an open river/canal line into a thin polygon barrier (15 m half-width). */
function lineBarrierPolygons(line: LatLng[], halfWidthM = 15): PCPolygon[] {
  if (line.length < 2) return [];
  const out: PCPolygon[] = [];
  const cos = Math.max(0.05, Math.abs(Math.cos((line[0].lat * Math.PI) / 180)));
  const h = halfWidthM / 111195;
  const rect = (a: LatLng, b: LatLng) => {
    const dx = (b.lng - a.lng) * cos;
    const dy = b.lat - a.lat;
    const len = Math.hypot(dx, dy);
    if (len < 1e-12) return;
    const offLng = (-dy / len) * (h / cos);
    const offLat = (dx / len) * h;
    const ring: PCRing = [
      [a.lng - offLng, a.lat - offLat],
      [a.lng + offLng, a.lat + offLat],
      [b.lng + offLng, b.lat + offLat],
      [b.lng - offLng, b.lat - offLat],
      [a.lng - offLng, a.lat - offLat],
    ];
    out.push([ring]);
  };
  for (let i = 0; i < line.length - 1; i++) rect(line[i], line[i + 1]);
  // Small squares at the vertices seal joints where a line bends.
  const hLng = h / cos;
  for (const p of line) {
    out.push([
      [
        [p.lng - hLng, p.lat - h],
        [p.lng + hLng, p.lat - h],
        [p.lng + hLng, p.lat + h],
        [p.lng - hLng, p.lat + h],
        [p.lng - hLng, p.lat - h],
      ],
    ]);
  }
  return out;
}

function openPCRing(ring: PCRing): LatLng[] {
  const pts = ring.slice(0, -1).map(([lng, lat]) => ({ lat, lng }));
  return pts.length >= 3 ? pts : ring.map(([lng, lat]) => ({ lat, lng }));
}

export async function fetchLandmasses(bounds: Bounds): Promise<LandmassFeature[]> {
  const key = boundsKey(bounds);
  const existing = landmassCache.get(key);
  if (existing) return existing;
  const saved = persistentGet<LandmassFeature[]>("landmasses-v2", key);
  if (Array.isArray(saved) && saved.length) {
    const hit = Promise.resolve(saved);
    landmassCache.set(key, hit);
    return hit;
  }
  const promise = (async () => {
    const queryBounds = padBounds(bounds, 0.15);
    const bb = bboxStr(queryBounds);
    const query = `[out:json][timeout:60];(
      nwr["natural"="water"](${bb});
      nwr["landuse"="reservoir"](${bb});
      nwr["waterway"="riverbank"](${bb});
      way["waterway"~"^(river|canal)$"](${bb});
      nwr["place"~"^(island|islet)$"](${bb});
    );out geom;`;
    const elements = await runOverpass(query, 60_000, { nonEmpty: true });
    const center: LatLng = { lat: (bounds.south + bounds.north) / 2, lng: (bounds.west + bounds.east) / 2 };

    const waterPolys: PCPolygon[] = [];
    const islandFeatures: Array<{ id: string; name: string; rings: BoundaryRing[]; areaKm2: number }> = [];

    for (const el of elements) {
      const tags = el.tags ?? {};
      const waterway = (tags.waterway ?? "").toLowerCase();
      const natural = (tags.natural ?? "").toLowerCase();
      const landuse = (tags.landuse ?? "").toLowerCase();
      const place = (tags.place ?? "").toLowerCase();
      const water = (tags.water ?? "").toLowerCase();

      if (place === "island" || place === "islet") {
        const rings = elementBoundaryRings(el, center);
        if (!rings.length) continue;
        const areaKm2 = boundaryAreaKm2(rings);
        if (areaKm2 > 0) {
          islandFeatures.push({
            id: `${el.type}/${el.id}`,
            name: tags.name || tags["name:en"] || (place === "islet" ? "Islet" : "Island"),
            rings,
            areaKm2,
          });
          waterPolys.push(...boundaryRingsToPolys(rings)); // carve islands out of surrounding land
        }
        continue;
      }

      // River/canal centerlines that aren't mapped as water areas still break land.
      if ((waterway === "river" || waterway === "canal") && el.type === "way") {
        const rec = el as unknown as { geometry?: unknown };
        const pts = coordsFromGeometry(rec.geometry);
        const closed = pts.length >= 4 && Math.abs(pts[0].lat - pts[pts.length - 1].lat) < 1e-9 && Math.abs(pts[0].lng - pts[pts.length - 1].lng) < 1e-9;
        if (!closed) {
          if (pts.length >= 2) waterPolys.push(...lineBarrierPolygons(pts));
          continue;
        }
      }

      if (natural === "water" || landuse === "reservoir" || waterway === "riverbank") {
        // Tiny decorative ponds/pools don't split a landmass and only add costly holes.
        if (["pond", "pool", "fountain", "reflecting_pool", "wading_basin", "wastewater"].includes(water)) continue;
        const rings = elementBoundaryRings(el, center);
        if (!rings.length) continue;
        const areaKm2 = boundaryAreaKm2(rings);
        if (areaKm2 < 0.0005) continue;
        waterPolys.push(...boundaryRingsToPolys(rings));
      }
    }

    const rectRing: PCRing = [
      [queryBounds.west, queryBounds.south],
      [queryBounds.east, queryBounds.south],
      [queryBounds.east, queryBounds.north],
      [queryBounds.west, queryBounds.north],
      [queryBounds.west, queryBounds.south],
    ];
    let land: PCMultiPolygon = [[rectRing]];
    if (waterPolys.length) {
      try {
        const clipUnion = pc.union(waterPolys as unknown as PCMultiPolygon);
        land = pc.difference([[rectRing]] as PCMultiPolygon, clipUnion);
      } catch {
        // If polygon clipping fails on malformed OSM geometry, fall back to island features only.
        land = [[rectRing]];
      }
    }

    const raw: Array<{ name: string; rings: BoundaryRing[]; areaKm2: number }> = [];
    for (const poly of land) {
      if (!poly.length) continue;
      const outer = openPCRing(poly[0]);
      const holes = poly.slice(1).map(openPCRing);
      if (outer.length < 3) continue;
      const rings: BoundaryRing[] = [{ outer, holes }];
      const areaKm2 = boundaryAreaKm2(rings);
      if (areaKm2 >= 0.0001) raw.push({ name: "Landmass", rings, areaKm2 });
    }
    for (const isl of islandFeatures) {
      if (isl.areaKm2 >= 0.0001) raw.push({ name: isl.name, rings: isl.rings, areaKm2: isl.areaKm2 });
    }
    raw.sort((a, b) => b.areaKm2 - a.areaKm2);
    const out: LandmassFeature[] = raw.map((f, i) => ({
      id: `lm-${i}`,
      name: f.name === "Landmass" ? `Landmass ${i + 1}` : f.name,
      rings: f.rings,
      areaKm2: f.areaKm2,
    }));
    persistentSet("landmasses-v2", key, out, 3);
    return out;
  })().catch((err) => {
    landmassCache.delete(key);
    throw err;
  });
  landmassCache.set(key, promise);
  return promise;
}

export function landmassAt(features: LandmassFeature[], p: LatLng): LandmassFeature | null {
  for (const f of features) {
    if (pointInBoundary(f.rings, p)) return f;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Elevation (Open-Meteo, chunked + cached)
// ---------------------------------------------------------------------------
const elevationCache = new Map<string, number>();

function elevationKey(p: LatLng): string {
  return `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
}

export async function fetchElevations(points: LatLng[]): Promise<number[]> {
  const missing = new Map<string, LatLng>();
  for (const p of points) {
    const k = elevationKey(p);
    if (elevationCache.has(k)) continue;
    const saved = persistentGet<number>("elevation", k);
    if (typeof saved === "number" && Number.isFinite(saved)) {
      elevationCache.set(k, saved);
      continue;
    }
    if (!missing.has(k)) missing.set(k, p);
  }
  const entries = [...missing.entries()];
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100);
    const lats = chunk.map(([, p]) => p.lat.toFixed(6)).join(",");
    const lngs = chunk.map(([, p]) => p.lng.toFixed(6)).join(",");
    const res = await fetchWithTimeout(`https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lngs}`, {}, 15000);
    if (!res.ok) throw new Error(`Elevation data is unavailable right now (HTTP ${res.status}).`);
    const raw = (await res.json()) as { elevation?: unknown };
    const elevs = raw.elevation;
    if (!Array.isArray(elevs) || elevs.length !== chunk.length || !elevs.every((v) => typeof v === "number")) {
      throw new Error("Elevation data was incomplete.");
    }
    const savedEntries: Array<[string, number]> = [];
    chunk.forEach(([k], j) => {
      const v = Number(elevs[j]);
      elevationCache.set(k, v);
      savedEntries.push([k, v]);
    });
    persistentSetMany("elevation", savedEntries, 5000);
  }
  return points.map((p) => elevationCache.get(elevationKey(p)) ?? NaN);
}

// ---------------------------------------------------------------------------
// Misc caches (tests)
// ---------------------------------------------------------------------------
export function clearGeoFeatureCaches(): void {
  transitLineCache.clear();
  waterBodyCache.clear();
  landmassCache.clear();
  elevationCache.clear();
  persistentClear("transitLines");
  persistentClear("waterBodies");
  persistentClear("landmasses");
  persistentClear("landmasses-v2");
  persistentClear("elevation");
}
