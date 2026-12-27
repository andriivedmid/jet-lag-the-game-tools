/**
 * Small persistent cache for immutable map lookups (stations, boundaries, POIs, admin
 * divisions, transit lines, water, landmasses, elevations). Uses localStorage because
 * cookies are far too small for geometry and the data never changes during play.
 *
 * Each cache name is one localStorage entry holding an ordered key→value map; the newest
 * key is always last. When the browser quota is hit, oldest keys are evicted until the
 * new value fits, so a few huge division polygons can never block saving anything else.
 */
const PREFIX = "hsc-data-v1:";
const memory = new Map<string, Record<string, unknown>>();

function hasStorage(): boolean {
  try {
    return typeof localStorage !== "undefined" && !!localStorage;
  } catch {
    return false;
  }
}

function load(name: string): Record<string, unknown> {
  const existing = memory.get(name);
  if (existing) return existing;
  let map: Record<string, unknown> = {};
  if (hasStorage()) {
    try {
      const raw = localStorage.getItem(PREFIX + name);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) map = parsed as Record<string, unknown>;
      }
    } catch {
      map = {};
    }
  }
  memory.set(name, map);
  return map;
}

function write(name: string, map: Record<string, unknown>): boolean {
  if (!hasStorage()) return true;
  try {
    localStorage.setItem(PREFIX + name, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

function save(name: string, map: Record<string, unknown>): void {
  if (write(name, map)) return;
  // Quota exceeded: drop the oldest entries (never the newest one) until the new map fits.
  const keys = Object.keys(map);
  while (keys.length > 1) {
    delete map[keys.shift()!];
    if (write(name, map)) return;
  }
}

export function persistentGet<T>(name: string, key: string): T | undefined {
  const map = load(name);
  return Object.prototype.hasOwnProperty.call(map, key) ? (map[key] as T) : undefined;
}

export function persistentSet<T>(name: string, key: string, value: T, maxEntries = 50): void {
  const map = load(name);
  delete map[key];
  map[key] = value;
  const keys = Object.keys(map);
  while (keys.length > maxEntries) delete map[keys.shift()!];
  save(name, map);
}

export function persistentSetMany<T>(name: string, entries: Array<[string, T]>, maxEntries = 5000): void {
  if (!entries.length) return;
  const map = load(name);
  for (const [key, value] of entries) {
    delete map[key];
    map[key] = value;
  }
  const keys = Object.keys(map);
  while (keys.length > maxEntries) delete map[keys.shift()!];
  save(name, map);
}

export function persistentDelete(name: string, key: string): void {
  const map = load(name);
  if (!Object.prototype.hasOwnProperty.call(map, key)) return;
  delete map[key];
  write(name, map);
}

export function persistentEntries<T>(name: string): Record<string, T> {
  return load(name) as Record<string, T>;
}

export function persistentClear(name: string): void {
  memory.delete(name);
  if (hasStorage()) {
    try {
      localStorage.removeItem(PREFIX + name);
    } catch {
      // ignore
    }
  }
}

/** Reset only the in-memory view (used by tests without touching real localStorage). */
export function persistentResetMemory(): void {
  memory.clear();
}
