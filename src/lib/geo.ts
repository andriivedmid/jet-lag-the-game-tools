import type { Bounds, GameSize, LatLng, Units } from "../types";

export const GRID_N = 84;
export const HAND_LIMIT = 6;
export const MAX_HAND_LIMIT = 9;

export const SIZE_META: Record<
  GameSize,
  {
    name: string;
    blurb: string;
    hidingMinutes: number;
    zoneRadiusM: number;
    defaultRadiusKm: number;
    scale: string;
  }
> = {
  small: {
    name: "Small",
    blurb: "A neighborhood or small city",
    hidingMinutes: 30,
    zoneRadiusM: 400,
    defaultRadiusKm: 2.5,
    scale: "~5 km across",
  },
  medium: {
    name: "Medium",
    blurb: "A whole city or metro area",
    hidingMinutes: 60,
    zoneRadiusM: 400,
    defaultRadiusKm: 10,
    scale: "~20 km across",
  },
  large: {
    name: "Large",
    blurb: "A region, island or small country",
    hidingMinutes: 180,
    zoneRadiusM: 800,
    defaultRadiusKm: 35,
    scale: "~70 km across",
  },
};

export const EARTH_RADIUS_M = 6_371_008.8;
const DEG = Math.PI / 180;

export function haversineMeters(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * DEG;
  const dLng = (b.lng - a.lng) * DEG;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Fast distance for grid solving (equirectangular projection). */
export function approxDistM(lat1: number, lng1: number, lat2: number, lng2: number, cosRef: number): number {
  const x = (lng2 - lng1) * DEG * cosRef;
  const y = (lat2 - lat1) * DEG;
  return Math.sqrt(x * x + y * y) * EARTH_RADIUS_M;
}

export function boundsFor(center: LatLng, radiusKm: number): Bounds {
  const radiusM = radiusKm * 1000;
  const dLat = (radiusM / EARTH_RADIUS_M) / DEG;
  const cos = Math.max(0.12, Math.cos(center.lat * DEG));
  const dLng = dLat / cos;
  return {
    south: Math.max(-85, center.lat - dLat),
    north: Math.min(85, center.lat + dLat),
    west: Math.max(-180, center.lng - dLng),
    east: Math.min(180, center.lng + dLng),
  };
}

export function boundsCenter(b: Bounds): LatLng {
  return { lat: (b.south + b.north) / 2, lng: (b.west + b.east) / 2 };
}

export function inBounds(b: Bounds, p: LatLng): boolean {
  return p.lat >= b.south && p.lat <= b.north && p.lng >= b.west && p.lng <= b.east;
}

/** The playable board is a circle of radiusKm around center. */
export function inCircle(center: LatLng, radiusKm: number, p: LatLng): boolean {
  return haversineMeters(center, p) <= radiusKm * 1000 + 0.5;
}

export function clampPointToBounds(b: Bounds, p: LatLng): LatLng {
  return {
    lat: Math.min(b.north, Math.max(b.south, p.lat)),
    lng: Math.min(b.east, Math.max(b.west, p.lng)),
  };
}

/** Cell centres. Index = row * n + col, row 0 = north edge, col 0 = west edge. */
export function makeCellCenters(bounds: Bounds, n: number): { lats: Float64Array; lngs: Float64Array } {
  const lats = new Float64Array(n * n);
  const lngs = new Float64Array(n * n);
  const dLat = (bounds.north - bounds.south) / n;
  const dLng = (bounds.east - bounds.west) / n;
  for (let row = 0; row < n; row++) {
    const lat = bounds.north - (row + 0.5) * dLat;
    for (let col = 0; col < n; col++) {
      const i = row * n + col;
      lats[i] = lat;
      lngs[i] = bounds.west + (col + 0.5) * dLng;
    }
  }
  return { lats, lngs };
}

export function cellIndexAt(bounds: Bounds, n: number, p: LatLng): number {
  const col = Math.min(n - 1, Math.max(0, Math.floor(((p.lng - bounds.west) / (bounds.east - bounds.west)) * n)));
  const row = Math.min(n - 1, Math.max(0, Math.floor(((bounds.north - p.lat) / (bounds.north - bounds.south)) * n)));
  return row * n + col;
}

type BufferLike = {
  from: (data: Uint8Array | string, enc?: string) => { buffer: ArrayBuffer; byteOffset: number; byteLength: number; toString(enc: string): string };
};
function nodeBuffer(): BufferLike | null {
  return (globalThis as unknown as { Buffer?: BufferLike }).Buffer ?? null;
}

export function decodeMask(mask: string): Uint8Array {
  if (typeof atob === "function") {
    const bin = atob(mask);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const B = nodeBuffer()!;
  const buf = B.from(mask, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export function encodeMask(cells: Uint8Array): string {
  if (typeof btoa === "function") {
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < cells.length; i += chunk) {
      bin += String.fromCharCode(...cells.subarray(i, i + chunk));
    }
    return btoa(bin);
  }
  return nodeBuffer()!.from(cells).toString("base64");
}

export function countCells(cells: Uint8Array): number {
  let c = 0;
  for (let i = 0; i < cells.length; i++) if (cells[i]) c++;
  return c;
}

export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** A random spot inside the circular board (used only as a fallback when no stations are available). */
export function randomHiderPoint(_bounds: Bounds, center: LatLng, radiusKm: number): LatLng {
  const angle = Math.random() * Math.PI * 2;
  const distKm = radiusKm * (0.25 + Math.random() * 0.55);
  const dLat = (distKm / 111.195) * Math.cos(angle);
  const dLng = (distKm / (111.195 * Math.max(0.12, Math.cos((center.lat * Math.PI) / 180)))) * Math.sin(angle);
  return { lat: center.lat + dLat, lng: center.lng + dLng };
}

export function formatCoord(p: LatLng): string {
  const ns = p.lat >= 0 ? "N" : "S";
  const ew = p.lng >= 0 ? "E" : "W";
  return `${Math.abs(p.lat).toFixed(4)}°${ns}, ${Math.abs(p.lng).toFixed(4)}°${ew}`;
}

export function formatDistanceMeters(m: number, units: Units, digits = 1): string {
  if (units === "metric") {
    if (m < 1000) return `${Math.round(m)} m`;
    const km = m / 1000;
    return `${km >= 10 ? Math.round(km) : Number(km.toFixed(digits))} km`;
  }
  const miles = m / 1609.344;
  if (miles < 0.2) return `${Math.round(m * 3.28084)} ft`;
  if (miles < 10) return `${Number(miles.toFixed(2))} mi`;
  return `${Math.round(miles)} mi`;
}

export function formatDistanceShort(m: number, units: Units): string {
  if (units === "metric") {
    if (m < 1000) return `${Math.round(m)} m`;
    const km = m / 1000;
    return `${Number(km.toFixed(km < 10 ? 1 : 0))} km`;
  }
  const mi = m / 1609.344;
  return `${Number(mi.toFixed(mi < 1 ? 2 : mi < 10 ? 1 : 0))} mi`;
}

export function formatClock(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function formatShortDuration(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}

export function uid(prefix = "id"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

export function boundsKey(b: Bounds): string {
  return [b.south, b.west, b.north, b.east].map((x) => x.toFixed(5)).join(",");
}

type PlanePoint = { x: number; y: number };

/** Clip a convex polygon to the half-plane nx*x + ny*y <= c (Sutherland–Hodgman). */
function clipPolygonHalfPlane(poly: PlanePoint[], nx: number, ny: number, c: number): PlanePoint[] {
  const out: PlanePoint[] = [];
  const eps = 1e-12;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = nx * a.x + ny * a.y - c;
    const db = nx * b.x + ny * b.y - c;
    const aIn = da <= eps;
    const bIn = db <= eps;
    if (aIn) out.push(a);
    if (aIn !== bIn) {
      const denom = da - db;
      const t = Math.abs(denom) < 1e-18 ? 0 : da / denom;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

/**
 * Exact Voronoi cell of `site` among point `others`, clipped to the board bounds.
 * Uses a local equirectangular plane (longitude scaled by cos(site latitude)), matching
 * the distance metric used for nearest-POI answers. Returns a convex ring (or [] if the
 * site is not nearest anywhere inside the bounds).
 */
export function voronoiCellPolygon(site: LatLng, others: LatLng[], bounds: Bounds): LatLng[] {
  const cos = Math.cos((site.lat * Math.PI) / 180);
  const sx = site.lng * cos;
  const sy = site.lat;
  let poly: PlanePoint[] = [
    { x: bounds.west * cos, y: bounds.south },
    { x: bounds.east * cos, y: bounds.south },
    { x: bounds.east * cos, y: bounds.north },
    { x: bounds.west * cos, y: bounds.north },
  ];
  for (const other of others) {
    const ox = other.lng * cos;
    const oy = other.lat;
    // Compare squared distances to site (s) and other (o):
    // |p - s|^2 <= |p - o|^2  <=>  2 p·(o - s) <= |o|^2 - |s|^2.
    const nx = ox - sx;
    const ny = oy - sy;
    if (nx * nx + ny * ny < 1e-24) continue; // duplicate site position
    const c = (ox * ox + oy * oy - sx * sx - sy * sy) / 2;
    poly = clipPolygonHalfPlane(poly, nx, ny, c);
    if (poly.length < 3) return [];
  }
  return poly.map((p) => ({ lat: p.y, lng: p.x / cos }));
}
