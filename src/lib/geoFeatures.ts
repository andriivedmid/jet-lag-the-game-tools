import type { Bounds, LatLng } from "../types";
import { boundaryAreaKm2, boundaryFromRelation, padBounds, pointInBoundary, type BoundaryMember, type BoundaryRing } from "./boundary";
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
// Landmasses (OSM islands/islets; absent = mainland)
// ---------------------------------------------------------------------------
export interface LandmassFeature {
  id: string;
  name: string;
  rings: BoundaryRing[];
  areaKm2: number;
}

const landmassCache = new Map<string, Promise<LandmassFeature[]>>();

export async function fetchLandmasses(bounds: Bounds): Promise<LandmassFeature[]> {
  const key = boundsKey(bounds);
  const existing = landmassCache.get(key);
  if (existing) return existing;
  const saved = persistentGet<LandmassFeature[]>("landmasses", key);
  if (Array.isArray(saved)) {
    const hit = Promise.resolve(saved);
    landmassCache.set(key, hit);
    return hit;
  }
  const promise = (async () => {
    const bb = bboxStr(padBounds(bounds, 0.15));
    const query = `[out:json][timeout:40];(nwr["place"~"^(island|islet|continent)$"](${bb}););out geom;`;
    const elements = await runOverpass(query, 40_000, { nonEmpty: true });
    const center: LatLng = { lat: (bounds.south + bounds.north) / 2, lng: (bounds.west + bounds.east) / 2 };
    const out: LandmassFeature[] = [];
    for (const el of elements) {
      const tags = el.tags ?? {};
      const name = tags.name || tags["name:en"] || "Unnamed island";
      const rec = el as unknown as { geometry?: unknown; members?: BoundaryMember[] };
      let rings: BoundaryRing[] = [];
      if (el.type === "relation" && Array.isArray(rec.members)) {
        rings = boundaryFromRelation(rec.members, center)?.rings ?? [];
      } else if (el.type === "way") {
        const pts = coordsFromGeometry(rec.geometry);
        if (pts.length >= 3) {
          const closed = pts[0].lat === pts[pts.length - 1].lat && pts[0].lng === pts[pts.length - 1].lng;
          rings = [{ outer: closed ? pts.slice(0, -1) : pts, holes: [] }];
        }
      }
      if (rings.length) out.push({ id: `${el.type}/${el.id}`, name, rings, areaKm2: boundaryAreaKm2(rings) });
    }
    out.sort((a, b) => a.areaKm2 - b.areaKm2);
    persistentSet("landmasses", key, out, 6);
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
  persistentClear("elevation");
}
