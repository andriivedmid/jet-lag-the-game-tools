import type {
  AdminArea,
  Bounds,
  LatLng,
  PoiFeature,
  PoiKey,
  TransitKind,
  TransitStation,
  Units,
  WeatherKey,
  WeatherTable,
} from "../types";
import { POI_META } from "../data/questions";
import { boundsKey, haversineMeters } from "./geo";
import { boundaryFromRelation, padBounds, pointInBoundary, unionBoundaryFromRelations, type BoundaryMember, type BoundaryRing, type CityBoundary } from "./boundary";
import { persistentClear, persistentDelete, persistentEntries, persistentGet, persistentSet, persistentSetMany } from "./persistentCache";

export function fetchWithTimeout(input: string, init: RequestInit = {}, ms = 20000): Promise<Response> {
  const ctrl = new AbortController();
  const outer = init.signal;
  const onAbort = () => ctrl.abort();
  if (outer) {
    if (outer.aborted) ctrl.abort();
    else outer.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(input, { ...init, signal: ctrl.signal }).finally(() => {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onAbort);
  });
}

// ---------------------------------------------------------------------------
// Geocoding (Photon)
// ---------------------------------------------------------------------------
export interface GeocodeResult {
  label: string;
  lat: number;
  lng: number;
  name?: string;
  osmType?: string;
  osmId?: number;
  osmKey?: string;
  osmValue?: string;
  country?: string;
  /** True when this result is a city/town/etc. boundary relation that can become the playing area. */
  isCityBoundary?: boolean;
  boundaryKind?: "city" | "region";
}

const CITY_PLACE_VALUES = new Set(["city", "town", "municipality", "borough", "village"]);
const REGION_PLACE_VALUES = new Set(["province", "state", "region", "county"]);

function boundaryKindOf(p: Record<string, string | undefined>): "city" | "region" | null {
  if (p.osm_type !== "R" || p.osm_key !== "place") return null;
  const v = (p.osm_value ?? "").toLowerCase();
  if (CITY_PLACE_VALUES.has(v)) return "city";
  if (REGION_PLACE_VALUES.has(v)) return "region";
  return null;
}

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: Record<string, string | undefined>;
}

function photonLabel(p: Record<string, string | undefined>): string {
  const parts: string[] = [];
  const street = [p.street, p.housenumber].filter(Boolean).join(" ");
  const primary = p.name || street;
  if (primary) parts.push(primary);
  if (p.name && p.city && p.name !== p.city) parts.push(p.city);
  if (!p.name && !p.city && p.district) parts.push(p.district);
  if (!p.city && p.county) parts.push(p.county);
  if (p.state && !parts.includes(p.state)) parts.push(p.state);
  if (p.country && parts.length < 4) parts.push(p.country);
  return [...new Set(parts.filter(Boolean))].slice(0, 4).join(", ");
}

const geocodeMemory = new Map<string, GeocodeResult[]>();

export async function searchPlaces(query: string): Promise<GeocodeResult[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const cacheKey = q.toLowerCase();
  const cached = geocodeMemory.get(cacheKey) ?? persistentGet<GeocodeResult[]>("geocode", cacheKey);
  if (cached) {
    geocodeMemory.set(cacheKey, cached);
    return cached;
  }
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6&lang=en`;
  const res = await fetchWithTimeout(url, {}, 10000);
  if (!res.ok) throw new Error(`Place search failed (${res.status})`);
  const data = (await res.json()) as { features?: PhotonFeature[] };
  const out: GeocodeResult[] = [];
  for (const f of data.features ?? []) {
    const coords = f.geometry?.coordinates;
    if (!coords) continue;
    const props = f.properties ?? {};
    const label = photonLabel(props);
    if (!label) continue;
    if (out.some((o) => o.label === label)) continue;
    const kind = boundaryKindOf(props);
    const osmId = props.osm_id ? Number(props.osm_id) : undefined;
    out.push({
      label,
      lat: coords[1],
      lng: coords[0],
      name: props.name,
      osmType: props.osm_type,
      osmId: Number.isFinite(osmId) ? osmId : undefined,
      osmKey: props.osm_key,
      osmValue: props.osm_value,
      country: props.country,
      isCityBoundary: !!kind && !!osmId,
      boundaryKind: kind ?? undefined,
    });
  }
  const result = out.slice(0, 6);
  geocodeMemory.set(cacheKey, result);
  persistentSet("geocode", cacheKey, result, 60);
  return result;
}

export async function reverseGeocode(p: LatLng): Promise<string | null> {
  const key = `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
  const cached = persistentGet<string | null>("reverseGeocode", key);
  if (cached !== undefined) return cached;
  try {
    const url = `https://photon.komoot.io/reverse?lat=${p.lat}&lon=${p.lng}&limit=1&lang=en`;
    const res = await fetchWithTimeout(url, {}, 8000);
    if (!res.ok) return null;
    const data = (await res.json()) as { features?: PhotonFeature[] };
    const props = data.features?.[0]?.properties;
    if (!props) return null;
    const label = photonLabel(props) || null;
    if (label) persistentSet("reverseGeocode", key, label, 100);
    return label;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Overpass plumbing
// ---------------------------------------------------------------------------
export interface OverpassElement {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
}

const OVERPASS_ENDPOINTS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.vk.com/osm/tools/overpass/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass-api.de/api/interpreter",
];

async function queryOverpass(endpoint: string, query: string, timeoutMs: number, signal?: AbortSignal): Promise<OverpassElement[]> {
  const res = await fetchWithTimeout(
    endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", Accept: "application/json" },
      body: `data=${encodeURIComponent(query)}`,
      signal,
    },
    timeoutMs,
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  let data: { elements?: OverpassElement[]; remark?: string };
  try {
    data = JSON.parse(text) as typeof data;
  } catch {
    throw new Error("Unexpected response from map data server");
  }
  if (!Array.isArray(data.elements)) throw new Error("Unexpected response from map data server");
  if (typeof data.remark === "string" && /error|timeout|timed out|memory/i.test(data.remark) && data.elements.length === 0) {
    throw new Error(data.remark);
  }
  return data.elements;
}

/**
 * Race the public Overpass mirrors and return the first valid element list.
 * With `{ nonEmpty: true }`, an empty reply doesn't win the race: we wait for a
 * mirror that actually has data (or return [] only if every usable mirror is empty).
 */
export async function runOverpass(
  query: string,
  timeoutMs = 18000,
  opts: { nonEmpty?: boolean; signal?: AbortSignal } = {},
): Promise<OverpassElement[]> {
  // One internal controller aborts the losing mirrors once a mirror wins, and also forwards
  // the caller's abort signal (e.g. the user switched cities while stations were loading).
  const raceCtrl = new AbortController();
  const outer = opts.signal;
  const onOuterAbort = () => raceCtrl.abort();
  if (outer) {
    if (outer.aborted) raceCtrl.abort();
    else outer.addEventListener("abort", onOuterAbort, { once: true });
  }
  if (outer?.aborted) {
    outer.removeEventListener("abort", onOuterAbort);
    throw new DOMException("Aborted", "AbortError");
  }
  const tasks = OVERPASS_ENDPOINTS.map((endpoint) =>
    queryOverpass(endpoint, query, timeoutMs, raceCtrl.signal).then((els) => {
      if (opts.nonEmpty && els.length === 0) throw new Error("__EMPTY__");
      return els;
    }),
  );
  try {
    return await Promise.any(tasks);
  } catch (err) {
    if (outer?.aborted) throw new DOMException("Aborted", "AbortError");
    if (opts.nonEmpty && err instanceof AggregateError) {
      const messages = err.errors.map((e) => (e instanceof Error ? e.message : String(e)));
      if (messages.includes("__EMPTY__")) return [];
      const detail = messages.slice(0, 2).join("; ");
      throw new Error(`OpenStreetMap data is unavailable right now (${detail}).`);
    }
    const detail =
      err instanceof AggregateError
        ? err.errors
            .map((e) => (e instanceof Error ? e.message : String(e)))
            .slice(0, 2)
            .join("; ")
        : err instanceof Error
          ? err.message
          : "network error";
    throw new Error(`OpenStreetMap data is unavailable right now (${detail}).`);
  } finally {
    outer?.removeEventListener("abort", onOuterAbort);
    // Cancel any losing mirror requests; the winning response has already been fully read.
    raceCtrl.abort();
  }
}

function bboxStr(b: Bounds): string {
  return `${b.south.toFixed(5)},${b.west.toFixed(5)},${b.north.toFixed(5)},${b.east.toFixed(5)}`;
}

// ---------------------------------------------------------------------------
// POIs
// ---------------------------------------------------------------------------
function overpassBody(poi: PoiKey, b: Bounds, limit: number): string {
  const bb = bboxStr(b);
  switch (poi) {
    case "airport":
      return `[out:json][timeout:25];(nwr["aeroway"="aerodrome"]["iata"](${bb}););out center ${limit};`;
    case "park":
      return `[out:json][timeout:25];(nwr["leisure"="park"](${bb}););out center ${limit};`;
    case "amusement-park":
      return `[out:json][timeout:25];(nwr["tourism"="theme_park"](${bb}););out center ${limit};`;
    case "zoo":
      return `[out:json][timeout:25];(nwr["tourism"="zoo"](${bb}););out center ${limit};`;
    case "aquarium":
      return `[out:json][timeout:25];(nwr["tourism"="aquarium"](${bb}););out center ${limit};`;
    case "zoo-or-aquarium":
      return `[out:json][timeout:25];(nwr["tourism"="zoo"](${bb});nwr["tourism"="aquarium"](${bb}););out center ${limit};`;
    case "golf-course":
      return `[out:json][timeout:25];(nwr["leisure"="golf_course"](${bb}););out center ${limit};`;
    case "museum":
      return `[out:json][timeout:25];(nwr["tourism"="museum"](${bb}););out center ${limit};`;
    case "movie-theater":
      return `[out:json][timeout:25];(nwr["amenity"="cinema"](${bb}););out center ${limit};`;
    case "hospital":
      return `[out:json][timeout:25];(nwr["amenity"="hospital"](${bb}););out center ${limit};`;
    case "library":
      return `[out:json][timeout:25];(nwr["amenity"="library"](${bb}););out center ${limit};`;
    case "consulate":
      return `[out:json][timeout:25];(nwr["diplomatic"="consulate"](${bb});nwr["office"="diplomatic"]["diplomatic"="consulate"](${bb}););out center ${limit};`;
    case "mountain":
      return `[out:json][timeout:25];(nwr["natural"="peak"](${bb}););out center ${limit};`;
    case "rail-station":
      return `[out:json][timeout:25];(nwr["railway"="station"](${bb}););out center ${limit};`;
    case "major-city":
      return `[out:json][timeout:25];(node["place"="city"]["population"~"^[1-9][0-9]{6,}$"](${bb}););out center ${limit};`;
  }
}

export interface PoiResult {
  features: PoiFeature[];
  truncated: boolean;
}

export interface PoiSearchOptions {
  /** Extra points (e.g. the seekers' spot) that need exact nearest-POI results too. */
  points?: LatLng[];
  /** Include every POI within this radius of a center (Tentacles reach) instead of doing nearest-POI expansion. */
  reach?: { center: LatLng; radiusM: number };
}

const poiCache = new Map<string, Promise<PoiResult>>();

export function clearPoiCache(): void {
  poiCache.clear();
  persistentClear("poi");
}

function pointInsideBounds(b: Bounds, p: LatLng): boolean {
  return p.lat >= b.south && p.lat <= b.north && p.lng >= b.west && p.lng <= b.east;
}

function poiCacheKey(poi: PoiKey, bounds: Bounds, opts?: PoiSearchOptions): string {
  // Points inside the board are already covered by board-wide nearest-POI expansion, so
  // moving the seekers inside the board does not change the required query/cache key.
  const outsidePts = (opts?.points ?? []).filter((p) => !pointInsideBounds(bounds, p));
  const points = outsidePts.length
    ? `p:${outsidePts
        .map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`)
        .sort()
        .join(";")}`
    : "";
  // A Tentacles reach centered inside the board is covered by expanding the whole board, so
  // the cache key depends only on the radius — moving the seekers does not trigger a refetch.
  const reachCenterInside = !!opts?.reach && pointInsideBounds(bounds, opts.reach.center);
  const reach = opts?.reach
    ? reachCenterInside
      ? `r:${Math.round(opts.reach.radiusM)}`
      : `r:${opts.reach.center.lat.toFixed(4)},${opts.reach.center.lng.toFixed(4)},${Math.round(opts.reach.radiusM)}`
    : "";
  return [poi, boundsKey(bounds), points, reach].filter(Boolean).join("|");
}

export async function fetchPois(poi: PoiKey, bounds: Bounds, force = false, opts?: PoiSearchOptions): Promise<PoiResult> {
  const key = poiCacheKey(poi, bounds, opts);
  if (force) {
    poiCache.delete(key);
    persistentClear("poi");
  }
  const existing = poiCache.get(key);
  if (existing) return existing;
  const saved = persistentGet<PoiResult>("poi", key);
  if (saved) {
    const hit = Promise.resolve(saved);
    poiCache.set(key, hit);
    return hit;
  }
  const promise = fetchPoisUncached(poi, bounds, opts)
    .then((result) => {
      persistentSet("poi", key, result, 40);
      return result;
    })
    .catch((err) => {
      poiCache.delete(key);
      throw err;
    });
  poiCache.set(key, promise);
  return promise;
}

function unionBounds(a: Bounds, b: Bounds): Bounds {
  return {
    south: Math.min(a.south, b.south),
    west: Math.min(a.west, b.west),
    north: Math.max(a.north, b.north),
    east: Math.max(a.east, b.east),
  };
}

function expandBoundsMeters(b: Bounds, meters: number): Bounds {
  if (!Number.isFinite(meters) || meters <= 0) return b;
  const latPad = meters / 111195;
  const cosLat = Math.max(0.02, Math.min(Math.abs(Math.cos((b.south * Math.PI) / 180)), Math.abs(Math.cos((b.north * Math.PI) / 180))));
  const lngPad = meters / (111195 * cosLat);
  return {
    south: Math.max(-90, b.south - latPad),
    north: Math.min(90, b.north + latPad),
    west: Math.max(-180, b.west - lngPad),
    east: Math.min(180, b.east + lngPad),
  };
}

function mergePoiFeatures(base: PoiFeature[], incoming: PoiFeature[]): PoiFeature[] {
  if (!incoming.length) return base;
  const seen = new Set(base.map((f) => f.id));
  const out = [...base];
  for (const f of incoming) {
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    out.push(f);
  }
  return out;
}

/** Grid of spots covering the board + worst-case cell half-diagonal, for completeness bounds. */
function boardCoverageSamples(bounds: Bounds): { points: LatLng[]; halfDiagM: number } {
  const N = 16;
  const points: LatLng[] = [];
  for (let i = 0; i <= N; i++) {
    const lat = bounds.south + ((bounds.north - bounds.south) * i) / N;
    for (let j = 0; j <= N; j++) {
      const lng = bounds.west + ((bounds.east - bounds.west) * j) / N;
      points.push({ lat, lng });
    }
  }
  const cosLat = Math.max(0.02, Math.min(Math.abs(Math.cos((bounds.south * Math.PI) / 180)), Math.abs(Math.cos((bounds.north * Math.PI) / 180))));
  const halfLatM = (((bounds.north - bounds.south) / N) * 111195) / 2;
  const halfLngM = (((bounds.east - bounds.west) / N) * 111195 * cosLat) / 2;
  return { points, halfDiagM: Math.hypot(halfLatM, halfLngM) };
}

function poiClusterRadiusM(poi: PoiKey): number {
  if (poi === "park") return 220; // adjacent lawns/sections of one park, or tiny unnamed fragments
  if (poi === "mountain" || poi === "major-city") return 80;
  return 120; // duplicate buildings/entrances of the same venue
}

/**
 * Collapse same-category POIs that sit within `radiusM` of each other into one feature.
 * Representative keeps the first real name (if any) at the component centroid.
 */
function clusterPoiFeatures(poi: PoiKey, features: PoiFeature[]): PoiFeature[] {
  if (features.length <= 1) return features;
  const radiusM = poiClusterRadiusM(poi);
  const label = POI_META[poi].label;
  const meanLat = features.reduce((s, f) => s + f.lat, 0) / features.length;
  const stepLat = (radiusM * 0.9) / 111195;
  const stepLng = stepLat / Math.max(0.05, Math.cos((meanLat * Math.PI) / 180));
  const cellKey = (lat: number, lng: number) => `${Math.floor(lat / stepLat)}:${Math.floor(lng / stepLng)}`;
  const buckets = new Map<string, number[]>();
  features.forEach((f, i) => {
    const k = cellKey(f.lat, f.lng);
    const list = buckets.get(k);
    if (list) list.push(i);
    else buckets.set(k, [i]);
  });
  const isFallbackName = (name: string) => name.startsWith(`${label} (`) && name.endsWith(")");
  const visited = new Uint8Array(features.length);
  const out: PoiFeature[] = [];
  for (let start = 0; start < features.length; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    const queue = [start];
    const comp: PoiFeature[] = [];
    while (queue.length) {
      const idx = queue.pop()!;
      const cur = features[idx];
      comp.push(cur);
      const cx = Math.floor(cur.lat / stepLat);
      const cy = Math.floor(cur.lng / stepLng);
      for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
          const list = buckets.get(`${cx + dx}:${cy + dy}`);
          if (!list) continue;
          for (const j of list) {
            if (visited[j]) continue;
            if (haversineMeters(cur, features[j]) < radiusM) {
              visited[j] = 1;
              queue.push(j);
            }
          }
        }
      }
    }
    if (comp.length === 1) {
      out.push(comp[0]);
      continue;
    }
    const rep = comp.find((f) => !isFallbackName(f.name)) ?? comp[0];
    out.push({
      id: rep.id,
      name: rep.name,
      lat: comp.reduce((s, f) => s + f.lat, 0) / comp.length,
      lng: comp.reduce((s, f) => s + f.lng, 0) / comp.length,
    });
  }
  return out;
}

async function fetchPoisUncached(poi: PoiKey, bounds: Bounds, opts?: PoiSearchOptions): Promise<PoiResult> {
  const limit = poi === "park" ? 2000 : poi === "major-city" ? 200 : 1500;
  let features: PoiFeature[] = [];
  let truncated = false;

  const queryBox = async (box: Bounds): Promise<void> => {
    try {
      const elements = await runOverpass(overpassBody(poi, box, limit), 26000, { nonEmpty: true });
      const res = normalizePois(poi, elements, limit);
      features = mergePoiFeatures(features, res.features);
      truncated = truncated || res.truncated;
    } catch (err) {
      const detail = err instanceof Error ? err.message : "network error";
      throw new Error(`Couldn't load ${POI_META[poi].plural} from OpenStreetMap. ${detail}`);
    }
  };

  // Tentacles only care about POIs within reach of the seekers' point. When the seekers are
  // inside the board, fetch everything within reach of any point on the board once, so
  // moving around does not requery. The solver still filters to the actual reach circle.
  if (opts?.reach) {
    const c = opts.reach.center;
    const reachBox = pointInsideBounds(bounds, c)
      ? expandBoundsMeters(bounds, opts.reach.radiusM + 1)
      : expandBoundsMeters({ south: c.lat, north: c.lat, west: c.lng, east: c.lng }, opts.reach.radiusM + 1);
    await queryBox(reachBox);
    return { features: clusterPoiFeatures(poi, features), truncated };
  }

  // Start inside the board. If there are none at all, progressively widen around the board
  // until we find the nearest ones (e.g. commercial airports outside a city boundary).
  await queryBox(bounds);
  if (!clusterPoiFeatures(poi, features).length) {
    let radiusM = 25_000;
    for (let k = 0; k < 6 && !clusterPoiFeatures(poi, features).length; k++) {
      await queryBox(expandBoundsMeters(bounds, radiusM));
      radiusM *= 2;
    }
  }
  const initial = clusterPoiFeatures(poi, features);
  if (!initial.length) return { features: [], truncated };

  // For every spot on the board, its nearest POI must be fetched. Let x be the largest
  // distance from any board spot to the nearest POI we already have; any still-missing
  // POI that could be nearest to a board spot must lie within x of the board. Query that
  // expanded area (plus balls around any extra points whose nearest result matters).
  const samples = boardCoverageSamples(bounds);
  let maxNearestM = 0;
  for (const p of samples.points) {
    const d = nearestPoiToPoint(initial, p).distanceM;
    if (d > maxNearestM) maxNearestM = d;
  }
  const boardPadM = maxNearestM + samples.halfDiagM + 1;
  let finalBox = expandBoundsMeters(bounds, boardPadM);
  for (const p of opts?.points ?? []) {
    if (pointInsideBounds(bounds, p)) continue; // already covered by the board expansion
    const d = nearestPoiToPoint(initial, p).distanceM;
    if (!Number.isFinite(d)) continue;
    const pointBox = expandBoundsMeters({ south: p.lat, north: p.lat, west: p.lng, east: p.lng }, d + 1);
    finalBox = unionBounds(finalBox, pointBox);
  }
  await queryBox(finalBox);
  return { features: clusterPoiFeatures(poi, features), truncated };
}

function normalizePois(poi: PoiKey, elements: OverpassElement[], limit: number): PoiResult {
  const meta = POI_META[poi];
  const seen = new Set<string>();
  const iataSeen = new Set<string>();
  const features: PoiFeature[] = [];
  for (const el of elements) {
    const tags = el.tags ?? {};
    const lat = typeof el.lat === "number" ? el.lat : el.center?.lat;
    const lng = typeof el.lon === "number" ? el.lon : el.center?.lon;
    if (typeof lat !== "number" || typeof lng !== "number") continue;
    const id = `${el.type ?? "n"}/${el.id ?? features.length}`;
    if (seen.has(id)) continue;
    seen.add(id);
    // Zoo enclosures/exhibits are often mapped as leisure=park + attraction=animal; they are
    // not parks for matching questions.
    if (poi === "park" && tags.attraction) continue;
    if (poi === "airport") {
      const code = tags.iata || id;
      if (iataSeen.has(code)) continue;
      iataSeen.add(code);
    }
    const name = tags["name:en"] || tags.name || `${meta.label} (${id})`;
    features.push({ id, name, lat, lng });
  }
  return { features, truncated: elements.length >= limit };
}

export function nearestPoiForCells(
  features: PoiFeature[],
  lats: Float64Array,
  lngs: Float64Array,
  refLat: number,
  withDistance = false,
): { indices: Int32Array; distances?: Float64Array } {
  const n = lats.length;
  const indices = new Int32Array(n);
  const distances = withDistance ? new Float64Array(n) : undefined;
  if (!features.length) {
    indices.fill(-1);
    distances?.fill(Infinity);
    return { indices, distances };
  }
  const cos = Math.cos((refLat * Math.PI) / 180);
  const kx = (Math.PI / 180) * 6371008.8 * cos;
  const ky = (Math.PI / 180) * 6371008.8;
  const fx = features.map((f) => f.lng * kx);
  const fy = features.map((f) => f.lat * ky);
  for (let i = 0; i < n; i++) {
    const x = lngs[i] * kx;
    const y = lats[i] * ky;
    let best = Infinity;
    let bestIdx = 0;
    for (let j = 0; j < features.length; j++) {
      const dx = x - fx[j];
      const dy = y - fy[j];
      const d2 = dx * dx + dy * dy;
      if (d2 < best) {
        best = d2;
        bestIdx = j;
      }
    }
    indices[i] = bestIdx;
    if (distances) distances[i] = Math.sqrt(best);
  }
  return { indices, distances };
}

export function nearestPoiToPoint(features: PoiFeature[], p: LatLng): { index: number; distanceM: number } {
  if (!features.length) return { index: -1, distanceM: Infinity };
  const cos = Math.cos((p.lat * Math.PI) / 180);
  const kx = (Math.PI / 180) * 6371008.8 * cos;
  const ky = (Math.PI / 180) * 6371008.8;
  const x = p.lng * kx;
  const y = p.lat * ky;
  let best = Infinity;
  let bestIdx = 0;
  for (let j = 0; j < features.length; j++) {
    const dx = x - features[j].lng * kx;
    const dy = y - features[j].lat * ky;
    const d2 = dx * dx + dy * dy;
    if (d2 < best) {
      best = d2;
      bestIdx = j;
    }
  }
  return { index: bestIdx, distanceM: Math.sqrt(best) };
}

export function nearestAmong(features: PoiFeature[], p: LatLng): number {
  return nearestPoiToPoint(features, p).index;
}

// ---------------------------------------------------------------------------
// Transit stations
// ---------------------------------------------------------------------------
/**
 * Overpass selector for transit stations. Tram stops are only added for board loading:
 * the admin-hierarchy query runs `is_in` per selected element, and including every
 * tram stop there makes the batch query time out on large cities.
 */
function stationSelector(bbox: string, opts: { tramStops?: boolean; busStops?: boolean } = {}): string {
  const parts = [
    `nwr["railway"~"^(station|halt)$"](${bbox});`,
    `nwr["station"~"^(subway|light_rail|tram|train|monorail|ferry)$"](${bbox});`,
    `nwr["amenity"~"^(bus_station|ferry_terminal)$"](${bbox});`,
  ];
  if (opts.busStops) {
    parts.push(`nwr["highway"="bus_stop"](${bbox});`);
    parts.push(`nwr["public_transport"~"^(platform|stop_position)$"]["bus"="yes"](${bbox});`);
  }
  parts.push(`nwr["public_transport"="station"](${bbox});`);
  if (opts.tramStops) parts.push(`nwr["railway"="tram_stop"](${bbox});`);
  return parts.join("");
}

/** Tags that mean a mapped station is not in operation (or only proposed/under construction). */
const INACTIVE_STATUS = new Set(["construction", "disused", "abandoned", "proposed", "planned", "razed", "removed"]);
const INACTIVE_KEYS = ["construction", "proposed", "abandoned", "disused"];

export function isInactiveStation(tags: Record<string, string>): boolean {
  for (const k of ["railway", "station", "public_transport", "amenity", "subway", "tram", "light_rail"]) {
    if (INACTIVE_STATUS.has((tags[k] ?? "").toLowerCase())) return true;
  }
  for (const k of INACTIVE_KEYS) {
    const v = (tags[k] ?? "").toLowerCase();
    if (v && v !== "no") return true;
  }
  return false;
}

export function stationKind(tags: Record<string, string>): TransitKind {
  const station = (tags.station ?? "").toLowerCase();
  const railway = (tags.railway ?? "").toLowerCase();
  const amenity = (tags.amenity ?? "").toLowerCase();
  const highway = (tags.highway ?? "").toLowerCase();
  const tram = (tags.tram ?? "").toLowerCase();
  const lightRail = (tags.light_rail ?? "").toLowerCase();
  if (station === "subway" || tags.subway === "yes" || railway === "subway") return "subway";
  // Explicit tram / light-rail tags win over generic railway=station|halt or a shared bus_stop tag.
  if (station === "light_rail" || station === "tram" || railway === "tram_stop" || lightRail === "yes") return "tram";
  if (station === "ferry" || amenity === "ferry_terminal") return "ferry";
  if (station === "bus" || amenity === "bus_station" || highway === "bus_stop" || tags.bus === "yes") return "bus";
  if (tags.aerialway) return "aerial";
  // The Kyiv funicular and other funiculars are neither mainline trains nor trams.
  if (station === "funicular") return "other";
  if (station === "train" || station === "monorail") return "rail";
  // A stop tagged tram=yes (without train=yes) is a tram stop even if mapped as a halt/station.
  if (tram === "yes" && tags.train !== "yes" && station !== "train") return "tram";
  if (railway === "station" || railway === "halt") return "rail";
  return "other";
}

/** Distinguish express tram / light-rail stations from ordinary on-street tram stops. */
export function tramServiceOf(tags: Record<string, string>): "express" | "street" {
  const station = (tags.station ?? "").toLowerCase();
  const railway = (tags.railway ?? "").toLowerCase();
  const lightRail = (tags.light_rail ?? "").toLowerCase();
  if (station === "light_rail" || lightRail === "yes") return "express";
  if (station === "tram" && railway !== "tram_stop") return "express";
  return "street";
}

export function stationEmoji(kind: TransitKind): string {
  switch (kind) {
    case "rail":
      return "🚉";
    case "subway":
      return "🚇";
    case "tram":
      return "🚊";
    case "bus":
      return "🚌";
    case "ferry":
      return "⛴️";
    case "aerial":
      return "🚠";
    default:
      return "🚏";
  }
}

const KIND_PRIORITY: Record<TransitKind, number> = { rail: 0, subway: 0, ferry: 1, tram: 2, bus: 3, aerial: 4, other: 5 };
const KIND_LABEL: Record<TransitKind, string> = { rail: "rail station", subway: "subway station", ferry: "ferry terminal", tram: "tram stop", bus: "bus station", aerial: "aerial tramway", other: "transit station" };

function fallbackStationName(tags: Record<string, string>, kind: TransitKind, id: string): string {
  if (tags.name || tags["name:en"]) return tags["name:en"] || tags.name;
  const operator = (tags.operator || tags.network || "").split(/[;,]/)[0].trim();
  if (operator) return `${operator} ${KIND_LABEL[kind]}`;
  if (tags.ref) return `Station ${tags.ref}`;
  return `Transit station ${id}`;
}

export function normalizeStations(
  elements: OverpassElement[],
  center: LatLng,
  radiusKm: number,
  queryTruncated: boolean,
  inside?: (s: TransitStation) => boolean,
): { stations: TransitStation[]; truncated: boolean } {
  const raw: Array<TransitStation & { priority: number; named: boolean }> = [];
  for (const el of elements) {
    const tags = el.tags ?? {};
    const lat = typeof el.lat === "number" ? el.lat : el.center?.lat;
    const lng = typeof el.lon === "number" ? el.lon : el.center?.lon;
    if (typeof lat !== "number" || typeof lng !== "number") continue;
    if (isInactiveStation(tags)) continue;
    const id = `${el.type ?? "node"}/${el.id ?? raw.length}`;
    const kind = stationKind(tags);
    raw.push({
      id,
      name: fallbackStationName(tags, kind, id),
      lat,
      lng,
      kind,
      ...(kind === "tram" ? { tramService: tramServiceOf(tags) } : {}),
      operator: tags.operator || tags.network || undefined,
      priority: KIND_PRIORITY[kind],
      named: !!(tags.name || tags["name:en"]),
    });
  }
  raw.sort((a, b) => a.priority - b.priority || Number(b.named) - Number(a.named));
  const merged: Array<TransitStation & { priority: number; named: boolean }> = [];
  // Spatial buckets (same-kind, 120 m radius) keep dedupe fast with thousands of bus stops.
  const stepLat = 110 / 111195;
  const stepLng = stepLat / Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
  const buckets = new Map<string, number[]>();
  const serviceOf = (s: TransitStation) => (s.kind === "tram" ? s.tramService ?? "street" : "");
  const bucketKey = (kind: TransitKind, cx: number, cy: number, service: string) => `${kind}:${service}:${cx}:${cy}`;
  const putInBucket = (idx: number) => {
    const m = merged[idx];
    const key = bucketKey(m.kind, Math.floor(m.lat / stepLat), Math.floor(m.lng / stepLng), serviceOf(m));
    const list = buckets.get(key);
    if (list) list.push(idx);
    else buckets.set(key, [idx]);
  };
  for (const cand of raw) {
    // Only collapse duplicates of the same mode. A metro station, tram stop and
    // mainline halt at one interchange are distinct stations — merging across
    // kinds used to hide metro/tram stops behind nearby train platforms.
    // Express tram stations and street tram stops are also kept separate.
    const cx = Math.floor(cand.lat / stepLat);
    const cy = Math.floor(cand.lng / stepLng);
    const service = serviceOf(cand);
    let dupIndex = -1;
    outer: for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const list = buckets.get(bucketKey(cand.kind, cx + dx, cy + dy, service));
        if (!list) continue;
        for (const idx of list) {
          if (haversineMeters(merged[idx], cand) < 120) {
            dupIndex = idx;
            break outer;
          }
        }
      }
    }
    if (dupIndex >= 0) {
      const existing = merged[dupIndex];
      if (!existing.named && cand.named) {
        merged[dupIndex] = { ...cand, priority: existing.priority, kind: existing.kind, lat: existing.lat, lng: existing.lng };
      }
      continue;
    }
    merged.push(cand);
    putInBucket(merged.length - 1);
  }
  const byDistance = (a: TransitStation, b: TransitStation) =>
    haversineMeters(center, a) - haversineMeters(center, b) || a.name.localeCompare(b.name);
  const all = merged
    .filter((s) => (inside ? inside(s) : haversineMeters(center, s) <= radiusKm * 1000 + 1))
    .map(({ priority: _p, named: _n, ...s }) => s)
    .sort(byDistance);
  // Never let a dense layer of bus stops crowd out rail/metro/tram/ferry stations. Non-bus
  // stations always come first (NYC has thousands of bus stops but only a few hundred subway
  // and rail stations); bus stops fill any remaining slots up to the board cap, nearest first.
  const core = all.filter((s) => s.kind !== "bus");
  const bus = all.filter((s) => s.kind === "bus");
  const keptCore = core.slice(0, MAX_BOARD_STATIONS);
  const keptBus = bus.slice(0, Math.max(0, MAX_BOARD_STATIONS - keptCore.length));
  const stations = [...keptCore, ...keptBus].sort(byDistance);
  const truncated = queryTruncated || keptCore.length < core.length || keptBus.length < bus.length;
  return { stations, truncated };
}

const stationCache = new Map<string, Promise<{ stations: TransitStation[]; truncated: boolean }>>();
const polygonStationCache = new Map<string, Promise<{ stations: TransitStation[]; truncated: boolean }>>();
const cityBoundaryCache = new Map<string, Promise<CityBoundary>>();

export function clearStationCache(): void {
  stationCache.clear();
  polygonStationCache.clear();
  cityBoundaryCache.clear();
  persistentClear("stations-v2");
  persistentClear("boundary");
}

const STATION_QUERY_LIMIT = 15000;
const STATION_BUS_QUERY_LIMIT = 25000;
const MAX_BOARD_STATIONS = 3000;

export function stationQuery(bounds: Bounds): string {
  const bb = bboxStr(bounds);
  return `[out:json][timeout:60];(${stationSelector(bb, { tramStops: true, busStops: true })});out center ${STATION_QUERY_LIMIT};`;
}

function stationCoreQuery(bounds: Bounds): string {
  const bb = bboxStr(bounds);
  return `[out:json][timeout:60];(${stationSelector(bb, { tramStops: true, busStops: false })});out center ${STATION_QUERY_LIMIT};`;
}

function stationBusQuery(bounds: Bounds): string {
  const bb = bboxStr(bounds);
  return `[out:json][timeout:60];(nwr["highway"="bus_stop"](${bb});nwr["public_transport"~"^(platform|stop_position)$"]["bus"="yes"](${bb}););out center ${STATION_BUS_QUERY_LIMIT};`;
}

/**
 * Fetch rail/metro/tram/ferry/bus-station elements separately from ordinary bus stops.
 * Mixing both in one capped Overpass query lets thousands of bus stops fill the response
 * limit and hide subway/rail stations (especially in New York City). The two queries run
 * in parallel; if the optional bus-stop lookup fails, the core stations still load.
 */
async function fetchAllStationElements(
  bounds: Bounds,
  signal?: AbortSignal,
): Promise<{ elements: OverpassElement[]; truncated: boolean }> {
  const [core, bus] = await Promise.allSettled([
    runOverpass(stationCoreQuery(bounds), 60000, { nonEmpty: true, signal }),
    runOverpass(stationBusQuery(bounds), 60000, { nonEmpty: true, signal }),
  ]);
  if (core.status === "rejected") throw core.reason;
  let busElements: OverpassElement[] = [];
  let busTruncated = false;
  if (bus.status === "fulfilled") {
    busElements = bus.value;
    busTruncated = busElements.length >= STATION_BUS_QUERY_LIMIT;
  } else if (signal?.aborted) {
    throw bus.reason;
  } else {
    // Bus stops are optional when the bus lookup times out/fails; core stations still load.
    busTruncated = true;
  }
  return {
    elements: [...core.value, ...busElements],
    truncated: core.value.length >= STATION_QUERY_LIMIT || busTruncated,
  };
}

/**
 * All transit stations inside a city/region boundary polygon. The Overpass query uses the
 * polygon's bounding box, then stations are filtered locally by point-in-boundary.
 */
export async function fetchTransitStationsInBoundary(
  rings: BoundaryRing[],
  bounds: Bounds,
  center: LatLng,
  force = false,
  signal?: AbortSignal,
): Promise<{ stations: TransitStation[]; truncated: boolean }> {
  const key = `poly:${boundsKey(bounds)}|${rings.length}|${rings[0]?.outer.length ?? 0}|${rings[0]?.outer[0]?.lat.toFixed(4) ?? ""}`;
  if (force) {
    polygonStationCache.delete(key);
    persistentClear("stations-v2");
  }
  const existing = polygonStationCache.get(key);
  if (existing) return existing;
  const saved = persistentGet<{ stations: TransitStation[]; truncated: boolean }>("stations-v2", key);
  if (saved) {
    const hit = Promise.resolve(saved);
    polygonStationCache.set(key, hit);
    return hit;
  }
  const promise = (async () => {
    const { elements, truncated } = await fetchAllStationElements(bounds, signal);
    const result = normalizeStations(elements, center, 0, truncated, (st) => pointInBoundary(rings, st));
    persistentSet("stations-v2", key, result, 6);
    return result;
  })().catch((err) => {
    if (polygonStationCache.get(key) === promise) polygonStationCache.delete(key);
    throw err;
  });
  polygonStationCache.set(key, promise);
  return promise;
}

/**
 * Fetch one OSM boundary relation (city/town/etc.), or several relations to union into one
 * metro-area board, and turn their geometry into a playable polygon/multi-polygon.
 */
export async function fetchCityBoundary(osmIds: number | number[], centerHint: LatLng, force = false, signal?: AbortSignal): Promise<CityBoundary> {
  const ids = [...new Set((Array.isArray(osmIds) ? osmIds : [osmIds]).filter((id) => Number.isFinite(id)))];
  if (!ids.length) throw new Error("No boundary relation was provided.");
  // The relation geometry is immutable, so the cache key is just the relation id(s) — the
  // same city selected via a preset or a search result reuses the stored boundary.
  const key = ids.join("+");
  if (force) {
    cityBoundaryCache.delete(key);
    persistentClear("boundary");
  }
  const existing = cityBoundaryCache.get(key);
  if (existing) return existing;
  const saved = persistentGet<CityBoundary>("boundary", key);
  if (saved?.rings?.length) {
    const hit = Promise.resolve(saved);
    cityBoundaryCache.set(key, hit);
    return hit;
  }
  const promise = (async () => {
    const timeoutSec = ids.length > 1 ? 60 : 45;
    const relClause = ids.length === 1 ? `rel(${ids[0]});` : `(${ids.map((id) => `rel(${id});`).join("")});`;
    const query = `[out:json][timeout:${timeoutSec}];${relClause}out geom;`;
    const elements = await runOverpass(query, timeoutSec * 1000, { nonEmpty: true, signal });
    const memberLists: BoundaryMember[][] = [];
    for (const id of ids) {
      const rel = elements.find((e) => e.type === "relation" && e.id === id);
      if (!rel) throw new Error(ids.length > 1 ? `Boundary relation ${id} was not found on OpenStreetMap.` : "City boundary relation was not found on OpenStreetMap.");
      const members = ((rel as unknown as { members?: BoundaryMember[] }).members ?? []) as BoundaryMember[];
      if (ids.length === 1) {
        const boundary = boundaryFromRelation(members, centerHint);
        if (!boundary || !boundary.rings.length) throw new Error("Could not assemble a polygon from this city's boundary.");
        return boundary;
      }
      memberLists.push(members);
    }
    // Multi-town boards (e.g. Larger Boston Area): dissolve shared borders so only the outer
    // boundary and genuine enclave holes are drawn instead of a web of internal city lines.
    const union = unionBoundaryFromRelations(memberLists, centerHint);
    if (!union || !union.rings.length) throw new Error("Could not assemble a polygon from this area's boundaries.");
    return union;
  })()
    .then((boundary) => {
      persistentSet("boundary", key, boundary, 8);
      return boundary;
    })
    .catch((err) => {
      if (cityBoundaryCache.get(key) === promise) cityBoundaryCache.delete(key);
      throw err;
    });
  cityBoundaryCache.set(key, promise);
  return promise;
}

export async function fetchTransitStations(
  center: LatLng,
  radiusKm: number,
  bounds: Bounds,
  force = false,
  signal?: AbortSignal,
): Promise<{ stations: TransitStation[]; truncated: boolean }> {
  const key = `${center.lat.toFixed(4)},${center.lng.toFixed(4)},${radiusKm.toFixed(3)}`;
  if (force) {
    stationCache.delete(key);
    persistentClear("stations-v2");
  }
  const existing = stationCache.get(key);
  if (existing) return existing;
  const saved = persistentGet<{ stations: TransitStation[]; truncated: boolean }>("stations-v2", key);
  if (saved) {
    const hit = Promise.resolve(saved);
    stationCache.set(key, hit);
    return hit;
  }
  const promise = (async () => {
    const { elements, truncated } = await fetchAllStationElements(bounds, signal);
    const result = normalizeStations(elements, center, radiusKm, truncated);
    persistentSet("stations-v2", key, result, 6);
    return result;
  })().catch((err) => {
    if (stationCache.get(key) === promise) stationCache.delete(key);
    throw err;
  });
  stationCache.set(key, promise);
  return promise;
}

export function nearestStation<T extends { lat: number; lng: number }>(stations: T[], p: LatLng, excludeId?: string): T | null {
  let best: T | null = null;
  let bestD = Infinity;
  for (const s of stations) {
    if (excludeId && (s as { id?: string }).id === excludeId) continue;
    const d = haversineMeters(s, p);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Administrative divisions
// ---------------------------------------------------------------------------
const ADMIN_FILTER = `["boundary"="administrative"]["admin_level"~"^(2|3|4|5|6|7|8|9|10)$"]`;

export function normalizeStationName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

export function parseAdminString(raw: string | undefined): AdminArea[] {
  if (!raw) return [];
  const out: AdminArea[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(";")) {
    const m = part.trim().match(/^\{(\d+):(.*)\}$/);
    if (!m) continue;
    const level = Number(m[1]);
    const [nameRaw, idRaw] = m[2].split("|");
    const name = (nameRaw ?? "").trim();
    let id = (idRaw ?? "").trim();
    if (!id) id = `${level}:${name}`;
    const key = `${level}|${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ level, id, name: name || `Administrative area ${id}` });
  }
  return out;
}

/**
 * Areas sorted by admin_level ascending. Within the same level, longer names come first
 * (e.g. "San Francisco County" before "San Francisco"), so consolidated city-counties
 * appear as county then city in the Nth-division ordering.
 */
export function sortAdminHierarchy(areas: AdminArea[]): AdminArea[] {
  return [...areas].sort((a, b) => a.level - b.level || b.name.localeCompare(a.name) || a.id.localeCompare(b.id));
}

export function adminDivisionFor(areas: AdminArea[] | null | undefined, rank: number): AdminArea | null {
  if (!areas || !areas.length) return null;
  if (rank === 0) return areas.find((a) => a.level === 2) ?? null;
  // One division per distinct OSM admin_level above country (levels 3–10). When a level has
  // several overlapping areas (e.g. a consolidated city and county), use a deterministic
  // canonical one: shortest name, then alphabetical. This keeps ranks stable across mirrors.
  const byLevel = new Map<number, AdminArea>();
  for (const a of areas) {
    if (a.level < 3 || a.level > 10) continue;
    const cur = byLevel.get(a.level);
    if (!cur || a.name.length < cur.name.length || (a.name.length === cur.name.length && a.name.localeCompare(cur.name) < 0)) {
      byLevel.set(a.level, a);
    }
  }
  const levels = [...byLevel.keys()].sort((a, b) => a - b);
  const level = levels[rank - 1];
  return level === undefined ? null : byLevel.get(level) ?? null;
}

export function adminAreaKey(area: AdminArea | null): string {
  // Station and seeker hierarchies both come from OSM boundaries now; compare by
  // admin_level + name so duplicate area IDs/mirror variants still match reliably.
  return area ? `${area.level}|${area.name}` : "none";
}

// All admin lookups are cached in memory and persisted to browser storage (localStorage;
// cookies are far too small for station hierarchies and boundary polygons). A board scan
// records the divisions touching the board plus the "universal" enclosing divisions, so any
// later point inside the scanned area (another station after Move, the seeker walking
// around, the hider) is resolved locally by point-in-polygon with no network query.
interface AdminScanRecord {
  bbox: Bounds;
  ids: string[];
  universal: AdminArea[];
}

const POINT_ADMIN_CACHE = "adminPoint";
const STATION_ADMIN_CACHE = "adminStation";
const DIVISION_CACHE = "adminDivision";
const SCAN_CACHE = "adminScan";

const pointAdminCache = new Map<string, Promise<AdminArea[]>>();

export function clearAdminCaches(): void {
  stationAdminCache.clear();
  pointAdminCache.clear();
  adminDivisionCache.clear();
  adminScanCache.clear();
  persistentClear(POINT_ADMIN_CACHE);
  persistentClear(STATION_ADMIN_CACHE);
  persistentClear(DIVISION_CACHE);
  persistentClear(SCAN_CACHE);
}

function isAdminAreaArray(v: unknown): v is AdminArea[] {
  return (
    Array.isArray(v) &&
    v.every(
      (a) =>
        !!a &&
        typeof a === "object" &&
        typeof (a as AdminArea).id === "string" &&
        typeof (a as AdminArea).name === "string" &&
        typeof (a as AdminArea).level === "number",
    )
  );
}

function isAdminScanRecord(v: unknown): v is AdminScanRecord {
  if (!v || typeof v !== "object") return false;
  const r = v as AdminScanRecord;
  const b = r.bbox;
  return (
    !!b &&
    typeof b.south === "number" &&
    typeof b.north === "number" &&
    typeof b.west === "number" &&
    typeof b.east === "number" &&
    Array.isArray(r.ids) &&
    r.ids.every((id) => typeof id === "string") &&
    isAdminAreaArray(r.universal)
  );
}

function scanRecordUsable(record: AdminScanRecord): boolean {
  // Every scanned division must have its polygon loaded; otherwise fall back to a fresh scan.
  return record.ids.every((id) => adminDivisionCache.has(id));
}

/**
 * Resolve a point's full administrative hierarchy from a persisted board scan when the
 * point lies inside the scanned bbox: universal enclosing divisions + point-in-polygon
 * against every scanned division. Returns null when no usable scan covers the point.
 */
function resolvePointAdminsLocally(p: LatLng): AdminArea[] | null {
  let best: AdminScanRecord | null = null;
  let bestSpan = Infinity;
  for (const record of Object.values(persistentEntries<AdminScanRecord>(SCAN_CACHE))) {
    if (!isAdminScanRecord(record) || !scanRecordUsable(record)) continue;
    const b = record.bbox;
    if (p.lat < b.south || p.lat > b.north || p.lng < b.west || p.lng > b.east) continue;
    const span = (b.north - b.south) * (b.east - b.west);
    if (span < bestSpan) {
      bestSpan = span;
      best = record;
    }
  }
  if (!best) return null;
  const found = new Map<string, AdminArea>();
  for (const a of best.universal) {
    const k = adminAreaKey(a);
    if (!found.has(k)) found.set(k, a);
  }
  for (const id of best.ids) {
    const g = adminDivisionCache.get(id);
    if (!g) continue;
    if (p.lat < g.bounds.south || p.lat > g.bounds.north || p.lng < g.bounds.west || p.lng > g.bounds.east) continue;
    if (pointInBoundary(g.rings, p)) {
      const k = adminAreaKey(g.area);
      if (!found.has(k)) found.set(k, g.area);
    }
  }
  return found.size ? [...found.values()] : null;
}

export async function fetchPointAdmins(p: LatLng): Promise<AdminArea[]> {
  const key = `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
  const existing = pointAdminCache.get(key);
  if (existing) return existing;
  const saved = persistentGet<AdminArea[]>(POINT_ADMIN_CACHE, key);
  if (isAdminAreaArray(saved) && saved.length) {
    const hit = Promise.resolve(saved);
    pointAdminCache.set(key, hit);
    return hit;
  }
  const local = resolvePointAdminsLocally(p);
  if (local) {
    const hit = Promise.resolve(local);
    pointAdminCache.set(key, hit);
    persistentSet(POINT_ADMIN_CACHE, key, local, 80);
    return hit;
  }
  const query = `[out:json][timeout:25];is_in(${p.lat.toFixed(6)},${p.lng.toFixed(6)})->.areas;area.areas${ADMIN_FILTER};out tags;`;
  const promise = runOverpass(query, 20000, { nonEmpty: true })
    .then((elements) => {
      const areas: AdminArea[] = [];
      const seen = new Set<string>();
      for (const el of elements) {
        const tags = el.tags ?? {};
        const level = Number(tags.admin_level);
        if (!Number.isFinite(level) || level < 2 || level > 10) continue;
        const id = String(el.id ?? `${level}:${tags.name ?? ""}`);
        const k = `${level}|${id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        areas.push({ level, id, name: tags.name || tags["name:en"] || `Area ${id}` });
      }
      if (areas.length) persistentSet(POINT_ADMIN_CACHE, key, areas, 80);
      return areas;
    })
    .catch((err) => {
      pointAdminCache.delete(key);
      throw err;
    });
  pointAdminCache.set(key, promise);
  return promise;
}

// ---------------------------------------------------------------------------
// Administrative division geometry + local membership lookup
// ---------------------------------------------------------------------------
// Instead of one slow Overpass `is_in` per station (hundreds of round-trips inside
// `foreach`), fetch the administrative polygons around the board once and test
// every station locally. The same geometry powers the map highlight preview.
interface AdminDivisionGeometry {
  area: AdminArea;
  rings: BoundaryRing[];
  bounds: Bounds;
}

const stationAdminCache = new Map<string, Promise<Array<AdminArea[] | null>>>();
const adminDivisionCache = new Map<string, AdminDivisionGeometry>();
const adminScanCache = new Map<string, Promise<AdminScanRecord>>();
for (const [id, geo] of Object.entries(persistentEntries<AdminDivisionGeometry>(DIVISION_CACHE))) {
  if (
    geo &&
    geo.area &&
    typeof geo.area.id === "string" &&
    typeof geo.area.name === "string" &&
    typeof geo.area.level === "number" &&
    Array.isArray(geo.rings) &&
    geo.bounds &&
    typeof geo.bounds.south === "number"
  ) {
    adminDivisionCache.set(id, geo);
  }
}

function persistAdminDivisions(ids: string[]): void {
  const entries: Array<[string, AdminDivisionGeometry]> = [];
  for (const id of ids) {
    const geo = adminDivisionCache.get(id);
    if (geo) entries.push([id, geo]);
  }
  if (entries.length) persistentSetMany(DIVISION_CACHE, entries, 120);
}

function areaIdFromRelationId(relId: number): string {
  return String(3_600_000_000 + relId);
}

function relationIdFromAreaId(areaId: string): number | null {
  const n = Number(areaId);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 3_600_000_000) return null;
  const relId = n - 3_600_000_000;
  return relId > 0 ? relId : null;
}

function ingestAdminRelation(el: OverpassElement, centerHint: LatLng): string | null {
  if (el.type !== "relation" || typeof el.id !== "number") return null;
  const tags = el.tags ?? {};
  const level = Number(tags.admin_level);
  if (!Number.isFinite(level) || level < 2 || level > 10) return null;
  const areaId = areaIdFromRelationId(el.id);
  const name = tags.name || tags["name:en"] || `Area ${areaId}`;
  const members = ((el as unknown as { members?: BoundaryMember[] }).members ?? []) as BoundaryMember[];
  const boundary = boundaryFromRelation(members, centerHint);
  if (!boundary || !boundary.rings.length) return null;
  const area: AdminArea = { level, id: areaId, name };
  adminDivisionCache.set(areaId, { area, rings: boundary.rings, bounds: boundary.bounds });
  return areaId;
}

/**
 * Admin relations whose boundaries touch the padded board bbox, plus the enclosing
 * ("universal") divisions of a reference point inside the board. One Overpass query for
 * the scan + one point lookup at most, then persisted for local point resolution.
 */
async function scanAdminDivisions(bounds: Bounds, centerHint: LatLng, ref: LatLng): Promise<AdminScanRecord> {
  const queryBounds = padBounds(bounds, 0.2);
  const key = `${queryBounds.south.toFixed(4)},${queryBounds.west.toFixed(4)},${queryBounds.north.toFixed(4)},${queryBounds.east.toFixed(4)}`;
  let promise = adminScanCache.get(key);
  if (!promise) {
    const saved = persistentGet<AdminScanRecord>(SCAN_CACHE, key);
    if (isAdminScanRecord(saved) && scanRecordUsable(saved)) {
      promise = Promise.resolve(saved);
    } else {
      const bb = bboxStr(queryBounds);
      const query = `[out:json][timeout:45];rel${ADMIN_FILTER}(${bb});out geom;`;
      promise = (async () => {
        const elements = await runOverpass(query, 45000, { nonEmpty: true });
        const ids: string[] = [];
        for (const el of elements) {
          const id = ingestAdminRelation(el, centerHint);
          if (id) ids.push(id);
        }
        const unique = [...new Set(ids)];
        persistAdminDivisions(unique);
        // The reference point is inside the board; any division containing it whose border
        // doesn't touch the padded bbox must contain the whole bbox.
        const refAreas = await fetchPointAdmins(ref);
        const idSet = new Set(unique);
        const record: AdminScanRecord = {
          bbox: queryBounds,
          ids: unique,
          universal: refAreas.filter((a) => !idSet.has(a.id)),
        };
        persistentSet(SCAN_CACHE, key, record, 8);
        return record;
      })().catch((err) => {
        adminScanCache.delete(key);
        throw err;
      });
    }
    adminScanCache.set(key, promise);
  }
  return promise;
}

/**
 * Return boundary rings for the given admin divisions (for map highlighting).
 * Divisions already loaded by the board scan are served from cache; any missing ones
 * (e.g. an enclosing county/state whose border doesn't touch the board bbox) are fetched by ID.
 */
export async function fetchAdminGeometries(areas: AdminArea[], centerHint: LatLng): Promise<Record<string, BoundaryRing[]>> {
  const wanted = [...new Map(areas.map((a) => [a.id, a])).values()];
  const missing = wanted.filter((a) => !adminDivisionCache.has(a.id) && relationIdFromAreaId(a.id) !== null);
  if (missing.length) {
    const relIds = [...new Set(missing.map((a) => relationIdFromAreaId(a.id)!).filter(Boolean))];
    const relPart = relIds.length === 1 ? `rel(${relIds[0]});` : `(${relIds.map((id) => `rel(${id});`).join("")});`;
    const query = `[out:json][timeout:45];${relPart}out geom;`;
    const elements = await runOverpass(query, 45000, { nonEmpty: true });
    const added: string[] = [];
    for (const el of elements) {
      const id = ingestAdminRelation(el, centerHint);
      if (id) added.push(id);
    }
    if (added.length) persistAdminDivisions([...new Set(added)]);
  }
  const out: Record<string, BoundaryRing[]> = {};
  for (const a of wanted) out[a.id] = adminDivisionCache.get(a.id)?.rings ?? [];
  return out;
}

function boundsCenter(b: Bounds): LatLng {
  return { lat: (b.south + b.north) / 2, lng: (b.west + b.east) / 2 };
}

/**
 * Fetch the full administrative hierarchy for every transit station on the board.
 * Returns an array aligned with `stations`; unknown entries are null (never eliminated).
 */
export async function fetchStationAdmins(stations: TransitStation[], bounds: Bounds, force = false): Promise<Array<AdminArea[] | null>> {
  const key = `${boundsKey(bounds)}|${stations.length}|${stations[0]?.id ?? ""}|${stations[stations.length - 1]?.id ?? ""}`;
  if (force) {
    stationAdminCache.delete(key);
    persistentDelete(STATION_ADMIN_CACHE, key);
  }
  let promise = stationAdminCache.get(key);
  if (!promise) {
    const saved = persistentGet<Array<AdminArea[] | null>>(STATION_ADMIN_CACHE, key);
    if (Array.isArray(saved) && saved.length === stations.length) {
      promise = Promise.resolve(saved);
    } else {
      promise = fetchStationAdminsUncached(stations, bounds)
        .then((result) => {
          persistentSet(STATION_ADMIN_CACHE, key, result, 6);
          return result;
        })
        .catch((err) => {
          stationAdminCache.delete(key);
          throw err;
        });
    }
    stationAdminCache.set(key, promise);
  }
  return promise;
}

/**
 * Warm every administrative lookup needed for admin questions as soon as a round starts:
 * station hierarchies, the seekers' hierarchy and the map-highlight polygons for each rank.
 * Results are cached in memory and persisted to browser storage, so the first admin
 * question is usually instant.
 */
export async function prefetchAdminData(stations: TransitStation[], bounds: Bounds, seeker: LatLng, center: LatLng): Promise<void> {
  try {
    // Ensure the board scan exists first: it persists the scanned divisions + universal
    // enclosing areas, so the seeker's hierarchy (and every later station on Move)
    // resolves locally even if the station-hierarchy result itself came from cache.
    if (stations.length) await scanAdminDivisions(bounds, boundsCenter(bounds), { lat: stations[0].lat, lng: stations[0].lng });
    const stationAdmins = await fetchStationAdmins(stations, bounds);
    const seekerAreas = await fetchPointAdmins(seeker);
    const byRank = new Map<number, Map<string, AdminArea>>();
    const add = (rank: number, area: AdminArea | null) => {
      if (!area) return;
      let map = byRank.get(rank);
      if (!map) {
        map = new Map();
        byRank.set(rank, map);
      }
      const k = adminAreaKey(area);
      if (!map.has(k)) map.set(k, area);
    };
    for (let rank = 1; rank <= 4; rank++) {
      add(rank, adminDivisionFor(seekerAreas, rank));
      for (const hierarchy of stationAdmins) add(rank, hierarchy ? adminDivisionFor(hierarchy, rank) : null);
    }
    for (const map of byRank.values()) {
      const areas = [...map.values()];
      if (!areas.length) continue;
      try {
        await fetchAdminGeometries(areas, center);
      } catch {
        // Keep warming the other ranks; this one can retry when a question needs it.
      }
    }
  } catch {
    // Background prefetch is best-effort; QuestionComposer still fetches on demand.
  }
}

async function fetchStationAdminsUncached(stations: TransitStation[], bounds: Bounds): Promise<Array<AdminArea[] | null>> {
  if (!stations.length) return [];
  const centerHint = boundsCenter(bounds);
  const ref = { lat: stations[0].lat, lng: stations[0].lng };
  // Scan divisions whose borders touch the board bbox, plus the enclosing hierarchy of one
  // point on the board. Any enclosing area whose border doesn't touch the bbox covers the
  // entire bbox, so it applies to all stations.
  const scan = await scanAdminDivisions(bounds, centerHint, ref);
  const scanned = scan.ids.map((id) => adminDivisionCache.get(id)).filter((g): g is AdminDivisionGeometry => !!g);
  const universal = scan.universal;

  return stations.map((st) => {
    const found = new Map<string, AdminArea>();
    for (const a of universal) {
      const k = adminAreaKey(a);
      if (!found.has(k)) found.set(k, a);
    }
    for (const g of scanned) {
      if (st.lat < g.bounds.south || st.lat > g.bounds.north || st.lng < g.bounds.west || st.lng > g.bounds.east) continue;
      if (pointInBoundary(g.rings, st)) {
        const k = adminAreaKey(g.area);
        if (!found.has(k)) found.set(k, g.area);
      }
    }
    const list = [...found.values()];
    return list.length ? list : null;
  });
}

// ---------------------------------------------------------------------------
// Weather (Open-Meteo)
// ---------------------------------------------------------------------------
const WEATHER_K = 8;
const WEATHER_TTL_MS = 20 * 60 * 1000;
const weatherCache = new Map<string, Promise<WeatherTable>>();

export function clearWeatherCache(): void {
  weatherCache.clear();
  persistentClear("weather");
}

export async function getWeatherTable(bounds: Bounds, force = false): Promise<WeatherTable> {
  const key = boundsKey(bounds);
  if (force) {
    weatherCache.delete(key);
    persistentDelete("weather", key);
  }
  const existing = weatherCache.get(key);
  if (existing) return existing;
  if (!force) {
    // Weather is time-sensitive, so the browser cache is only reused for a short window
    // (covering moving around / reopening the question during the same round).
    const saved = persistentGet<{ at: number; table: WeatherTable }>("weather", key);
    if (saved && Date.now() - saved.at < WEATHER_TTL_MS && saved.table?.values) {
      const hit = Promise.resolve(saved.table);
      weatherCache.set(key, hit);
      return hit;
    }
  }
  const promise = fetchWeather(bounds)
    .then((table) => {
      persistentSet("weather", key, { at: Date.now(), table }, 4);
      return table;
    })
    .catch((err) => {
      weatherCache.delete(key);
      throw err;
    });
  weatherCache.set(key, promise);
  return promise;
}

async function fetchWeather(bounds: Bounds): Promise<WeatherTable> {
  const k = WEATHER_K;
  const lats: string[] = [];
  const lngs: string[] = [];
  for (let r = 0; r < k; r++) {
    const lat = bounds.south + ((bounds.north - bounds.south) * r) / (k - 1);
    for (let c = 0; c < k; c++) {
      const lng = bounds.west + ((bounds.east - bounds.west) * c) / (k - 1);
      lats.push(lat.toFixed(5));
      lngs.push(lng.toFixed(5));
    }
  }
  const count = k * k;
  const forecastUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${lats.join(",")}&longitude=${lngs.join(",")}` +
    `&current=temperature_2m,relative_humidity_2m,wind_speed_10m,precipitation_probability&wind_speed_unit=kmh&timezone=auto`;
  const airUrl =
    `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lats.join(",")}&longitude=${lngs.join(",")}` +
    `&current=european_aqi&timezone=auto`;
  const [fRes, aRes] = await Promise.all([fetchWithTimeout(forecastUrl, {}, 20000), fetchWithTimeout(airUrl, {}, 20000)]);
  if (!fRes.ok) throw new Error(`Weather service returned ${fRes.status}`);
  if (!aRes.ok) throw new Error(`Air quality service returned ${aRes.status}`);
  const fJson = (await fRes.json()) as unknown;
  const aJson = (await aRes.json()) as unknown;
  const forecasts = (Array.isArray(fJson) ? fJson : [fJson]) as Array<{ current?: Record<string, number | null> }>;
  const airs = (Array.isArray(aJson) ? aJson : [aJson]) as Array<{ current?: Record<string, number | null> }>;
  if (forecasts.length !== count || airs.length !== count) throw new Error("Weather service returned an unexpected shape");
  const values: Record<WeatherKey, number[]> = { temperature: [], humidity: [], wind: [], rain: [], air: [] };
  for (let i = 0; i < count; i++) {
    const fc = forecasts[i].current ?? {};
    const ac = airs[i].current ?? {};
    values.temperature.push(num(fc.temperature_2m));
    values.humidity.push(num(fc.relative_humidity_2m));
    values.wind.push(num(fc.wind_speed_10m));
    values.rain.push(num(fc.precipitation_probability));
    values.air.push(num(ac.european_aqi));
  }
  return { bounds, k, values };
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

export function sampleWeather(table: WeatherTable, lat: number, lng: number, metric: WeatherKey): number {
  const { bounds: b, k, values } = table;
  const arr = values[metric];
  const rowF = Math.min(1, Math.max(0, (lat - b.south) / (b.north - b.south))) * (k - 1);
  const colF = Math.min(1, Math.max(0, (lng - b.west) / (b.east - b.west))) * (k - 1);
  const r0 = Math.min(k - 2, Math.floor(rowF));
  const c0 = Math.min(k - 2, Math.floor(colF));
  const fr = rowF - r0;
  const fc = colF - c0;
  const v00 = arr[r0 * k + c0];
  const v01 = arr[r0 * k + c0 + 1];
  const v10 = arr[(r0 + 1) * k + c0];
  const v11 = arr[(r0 + 1) * k + c0 + 1];
  if (![v00, v01, v10, v11].every(Number.isFinite)) return NaN;
  return (v00 * (1 - fc) + v01 * fc) * (1 - fr) + (v10 * (1 - fc) + v11 * fc) * fr;
}

export function weatherValueLabel(metric: WeatherKey, value: number, units: Units): string {
  if (!Number.isFinite(value)) return "–";
  switch (metric) {
    case "temperature":
      return units === "imperial" ? `${Math.round((value * 9) / 5 + 32)}°F` : `${Math.round(value)}°C`;
    case "humidity":
      return `${Math.round(value)}%`;
    case "wind":
      return units === "imperial" ? `${Math.round(value * 0.621371)} mph` : `${Math.round(value)} km/h`;
    case "rain":
      return `${Math.round(value)}%`;
    case "air":
      return `${Math.round(value)} EAQI`;
  }
}
