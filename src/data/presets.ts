export interface PlacePreset {
  id: string;
  label: string;
  fullLabel: string;
  lat: number;
  lng: number;
  emoji: string;
  /** OSM relation id for the city boundary polygon (used as the playing area). */
  osmId: number;
  /** Additional OSM relation ids unioned with the main boundary (e.g. a metro area made of several towns). */
  extraOsmIds?: number[];
}

export const PLACE_PRESETS: PlacePreset[] = [
  { id: "kyiv", label: "Kyiv", fullLabel: "Kyiv, Ukraine", lat: 50.4501, lng: 30.5234, emoji: "🇺🇦", osmId: 421866 },
  {
    id: "boston",
    label: "Larger Boston Area",
    fullLabel: "Larger Boston Area, MA",
    lat: 42.3601,
    lng: -71.0589,
    emoji: "🦞",
    osmId: 2315704, // Boston
    // Cambridge, Somerville, Brookline, Newton, Quincy, Braintree, Milton, Revere, Malden, Medford.
    // Together these municipalities contain every MBTA subway and light-rail station.
    extraOsmIds: [1933745, 1933746, 2306361, 1942017, 2387397, 2388233, 2315739, 2362362, 1842140, 1931997],
  },
  { id: "nyc", label: "New York", fullLabel: "New York City, NY", lat: 40.7128, lng: -74.006, emoji: "🗽", osmId: 175905 },
  { id: "providence", label: "Providence", fullLabel: "Providence, RI", lat: 41.824, lng: -71.4128, emoji: "⚓", osmId: 191210 },
  { id: "paris", label: "Paris", fullLabel: "Paris, France", lat: 48.8566, lng: 2.3522, emoji: "🥐", osmId: 7444 },
  { id: "tokyo", label: "Tokyo", fullLabel: "Tokyo, Japan", lat: 35.6762, lng: 139.6503, emoji: "🗾", osmId: 1543125 },
];
