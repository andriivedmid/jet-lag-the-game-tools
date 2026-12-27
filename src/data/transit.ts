import type { TransitKind } from "../types";

export interface TransitFilterMeta {
  key: TransitKind;
  label: string;
  emoji: string;
  blurb: string;
}

/** The selectable transit types shown in setup. "other" also covers aerial tramways. */
export const TRANSIT_FILTERS: TransitFilterMeta[] = [
  { key: "rail", label: "Trains", emoji: "🚆", blurb: "Railway stations & halts" },
  { key: "subway", label: "Metro", emoji: "🚇", blurb: "Subway & underground stations" },
  { key: "tram", label: "Trams", emoji: "🚊", blurb: "Tram & light-rail stops and stations" },
  { key: "bus", label: "Buses", emoji: "🚌", blurb: "Bus stations & transit centres" },
  { key: "ferry", label: "Ferries", emoji: "⛴️", blurb: "Ferry terminals" },
  { key: "other", label: "Aerial & other", emoji: "🚠", blurb: "Aerial tramways & other stations" },
];

export const TRANSIT_FILTER_KEYS: TransitKind[] = TRANSIT_FILTERS.map((f) => f.key);

export const DEFAULT_TRANSIT_TYPES: TransitKind[] = [...TRANSIT_FILTER_KEYS];

/** Coerce anything persisted or passed in into a valid, deduplicated, non-empty type list. */
export function normalizeTransitTypes(types: TransitKind[] | undefined | null): TransitKind[] {
  if (!types || !types.length) return [...DEFAULT_TRANSIT_TYPES];
  const out: TransitKind[] = [];
  for (const raw of types) {
    const t: TransitKind = raw === "aerial" ? "other" : raw;
    if (TRANSIT_FILTER_KEYS.includes(t) && !out.includes(t)) out.push(t);
  }
  return out.length ? out : [...DEFAULT_TRANSIT_TYPES];
}

/** Does a station of `kind` belong to one of the enabled transit types? */
export function matchesTransitTypes(kind: TransitKind, types: TransitKind[] | undefined | null): boolean {
  const enabled = normalizeTransitTypes(types);
  if (kind === "aerial" || kind === "other") return enabled.includes("other");
  return enabled.includes(kind);
}

export function transitFilterLabel(key: TransitKind): string {
  return TRANSIT_FILTERS.find((f) => f.key === key)?.label ?? key;
}
