import type {
  Category,
  DistanceOption,
  GameSize,
  Mode,
  PendingQuestion,
  PoiKey,
  QuestionDef,
  Units,
  WeatherKey,
} from "../types";
import {
  RADAR_EXPERT,
  RADAR_STANDARD,
  TENTACLE_RADIUS_FAR,
  TENTACLE_RADIUS_NEAR,
  THERMO_EXPERT,
  THERMO_STANDARD,
  allDistanceOptions,
  optionApplies,
} from "./distances";

export interface PoiMeta {
  key: PoiKey;
  label: string;
  article: string;
  plural: string;
  icon: string;
}

export const POI_META: Record<PoiKey, PoiMeta> = {
  airport: { key: "airport", label: "Commercial airport", article: "a commercial airport", plural: "commercial airports", icon: "✈️" },
  park: { key: "park", label: "Park", article: "a park", plural: "parks", icon: "🌳" },
  "amusement-park": { key: "amusement-park", label: "Amusement park", article: "an amusement park", plural: "amusement parks", icon: "🎢" },
  zoo: { key: "zoo", label: "Zoo", article: "a zoo", plural: "zoos", icon: "🦁" },
  aquarium: { key: "aquarium", label: "Aquarium", article: "an aquarium", plural: "aquariums", icon: "🐠" },
  "zoo-or-aquarium": { key: "zoo-or-aquarium", label: "Zoo or aquarium", article: "a zoo or aquarium", plural: "zoos and aquariums", icon: "🦁" },
  "golf-course": { key: "golf-course", label: "Golf course", article: "a golf course", plural: "golf courses", icon: "⛳" },
  museum: { key: "museum", label: "Museum", article: "a museum", plural: "museums", icon: "🏛️" },
  "movie-theater": { key: "movie-theater", label: "Movie theater", article: "a movie theater", plural: "movie theaters", icon: "🎬" },
  hospital: { key: "hospital", label: "Hospital", article: "a hospital", plural: "hospitals", icon: "🏥" },
  library: { key: "library", label: "Library", article: "a library", plural: "libraries", icon: "📚" },
  consulate: { key: "consulate", label: "Foreign consulate", article: "a foreign consulate", plural: "foreign consulates", icon: "🛂" },
  mountain: { key: "mountain", label: "Mountain", article: "a mountain", plural: "mountains", icon: "⛰️" },
  "rail-station": { key: "rail-station", label: "Rail station", article: "a rail station", plural: "rail stations", icon: "🚉" },
  "major-city": { key: "major-city", label: "Major city", article: "a major city", plural: "major cities", icon: "🏙️" },
};

export const CATEGORY_META: Record<Category, { label: string; plural: string; icon: string; blurb: string }> = {
  matching: { label: "Matching", plural: "Matching", icon: "🔗", blurb: "Is your nearest ___ the same as mine?" },
  measuring: { label: "Measuring", plural: "Measuring", icon: "📐", blurb: "Closer to or further from ___ than me?" },
  radar: { label: "Radar", plural: "Radar", icon: "📡", blurb: "Are you within ___ of me?" },
  thermometer: { label: "Thermometer", plural: "Thermometer", icon: "🌡️", blurb: "After traveling ___, hotter or colder?" },
  tentacles: { label: "Tentacles", plural: "Tentacles", icon: "🐙", blurb: "Within ___ of me, which ___ are you nearest?" },
  photo: { label: "Photo", plural: "Photos", icon: "📸", blurb: "Send me a photo of ___." },
  weather: { label: "Weather", plural: "Weather", icon: "⛅", blurb: "Is your ___ higher or lower than mine?" },
};

export const WEATHER_META: Record<WeatherKey, { label: string; icon: string; unit: string; metricLabel: string }> = {
  temperature: { label: "Temperature", icon: "🌡️", unit: "°", metricLabel: "temperature" },
  humidity: { label: "Humidity", icon: "💧", unit: "%", metricLabel: "humidity" },
  wind: { label: "Wind speed", icon: "💨", unit: "km/h", metricLabel: "wind speed" },
  rain: { label: "Chance of rain", icon: "🌧️", unit: "%", metricLabel: "chance of rain" },
  air: { label: "Air quality", icon: "🏭", unit: "EAQI", metricLabel: "air quality" },
};

export const MODE_META: Record<
  Mode,
  { name: string; kicker: string; blurb: string; accent: string }
> = {
  standard: {
    name: "Standard",
    kicker: "Classic Hide + Seek",
    blurb: "Six question categories, the full hider deck and the classic game board.",
    accent: "teal",
  },
  expert: {
    name: "Expert Mode",
    kicker: "New · Season 20 rules",
    blurb: "No Measuring or Tentacles. A wrong yes/no guess doubles the hider's reward. Weather questions added.",
    accent: "coral",
  },
};

const D = allDistanceOptions();
export const DISTANCE_OPTIONS_LOOKUP = D;

export function ordinal(n: number): string {
  return n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`;
}

/** Clear wording for an admin-division question once the seekers' actual division is known. */
export function adminDivisionPrompt(rank: number, seekerArea?: { name: string; level: number } | null): string {
  if (rank === 0) return "Is your country the same as mine?";
  const ord = ordinal(rank);
  if (!seekerArea) {
    return `My ${ord} administrative division isn't mapped on OpenStreetMap. Is yours also unmapped (so we're both at “none”)?`;
  }
  return `Is your ${ord} administrative division the same as mine — ${seekerArea.name} (OSM admin level ${seekerArea.level})?`;
}

function promptFor(def: QuestionDef, units: Units, customLabel?: string): string {
  const poi = def.poi ? POI_META[def.poi] : undefined;
  const dist = def.distId ? D[def.distId]?.[units].label : customLabel ?? "";
  switch (def.kind) {
    case "poi-match":
      return `Is your nearest ${poi!.article.slice(2)} the same as my nearest ${poi!.article.slice(2)}?`;
    case "field-match":
      return def.label === "Transit line"
        ? "Does my nearest transit line stop at your station?"
        : def.label === "Foreign country"
          ? "Is your foreign country the same as mine?"
          : def.label === "Degree of latitude"
            ? "Is your degree of latitude the same as mine?"
            : def.label === "Degree of longitude"
              ? "Is your degree of longitude the same as mine?"
              : `Is your nearest ${def.label.toLowerCase()} the same as mine?`;
    case "poi-measure":
    case "field-measure":
    case "water-measure":
    case "elevation-measure":
    case "admin-border":
      return `Compared to me, are you closer to or further from ${def.label.startsWith("A ") || def.label.startsWith("An ") || def.label.startsWith("Sea ") ? def.label.toLowerCase() : poi ? poi.article : def.label.toLowerCase()}?`;
    case "station-name-length":
      return "Is your station's name the same length as my nearest station's name?";
    case "transit-line":
      return "Does my nearest transit line stop at your station?";
    case "landmass":
      return "Are you on the same landmass as me?";
    case "water-match":
      return "Is your nearest major body of water the same as mine?";
    case "coord-match":
      return def.axis === "lat" ? "Is your degree of latitude the same as mine?" : "Is your degree of longitude the same as mine?";
    case "admin-match": {
      const rank = def.adminRank ?? 0;
      if (rank === 0) return "Is your country the same as mine?";
      return `Is your ${ordinal(rank)} administrative division the same as mine?`;
    }
    case "radar":
      return `Are you within ${dist} of me?`;
    case "thermometer":
      return `After traveling ${dist}, am I hotter or colder?`;
    case "tentacle":
    case "metro-tentacle":
      return poi
        ? `Within ${dist} of me, which ${poi.plural} are you nearest to? (You must also be within ${dist}.)`
        : `Within ${dist} of me, which metro lines are you nearest to? (You must also be within ${dist}.)`;
    case "photo":
      return `Send me a photo of ${def.label.charAt(0).toLowerCase() + def.label.slice(1)}.`;
    case "weather":
      return `Is your ${WEATHER_META[def.weather!].metricLabel} higher or lower than mine?`;
  }
}

// ---------------------------------------------------------------------------
// Standard · Matching
// ---------------------------------------------------------------------------
const STD_MATCH_GROUPS: Array<[string, Array<[string, PoiKey, string] | [string, null, string, string?]>]> = [
  [
    "Transit",
    [
      ["Commercial airport", "airport", "✈️"],
      ["Transit line", null, "🚆"],
      ["Station name length", null, "📏"],
      ["Street or path", null, "🛣️"],
    ],
  ],
  [
    "Administrative divisions",
    [
      ["1st admin. division", null, "🗺️"],
      ["2nd admin. division", null, "📍"],
      ["3rd admin. division", null, "🏙️"],
      ["4th admin. division", null, "🏘️"],
    ],
  ],
  [
    "Natural",
    [
      ["Mountain", "mountain", "⛰️"],
      ["Landmass", null, "🏝️"],
      ["Park", "park", "🌳"],
    ],
  ],
  [
    "Places of interest",
    [
      ["Amusement park", "amusement-park", "🎢"],
      ["Zoo", "zoo", "🦁"],
      ["Aquarium", "aquarium", "🐠"],
      ["Golf course", "golf-course", "⛳"],
      ["Museum", "museum", "🏛️"],
      ["Movie theater", "movie-theater", "🎬"],
    ],
  ],
  [
    "Public utilities",
    [
      ["Hospital", "hospital", "🏥"],
      ["Library", "library", "📚"],
      ["Foreign consulate", "consulate", "🛂"],
    ],
  ],
];

function standardMatching(): QuestionDef[] {
  const out: QuestionDef[] = [];
  let n = 0;
  for (const [group, items] of STD_MATCH_GROUPS) {
    for (const [label, poi, icon] of items) {
      n++;
      const isAdmin = group === "Administrative divisions";
      // Transit line is a manual field check (the hider verifies whether the seekers' nearest
      // line stops at their station) rather than an auto-solved OSM route lookup.
      const kind: QuestionDef["kind"] = poi
        ? "poi-match"
        : isAdmin
          ? "admin-match"
          : label === "Station name length"
            ? "station-name-length"
            : label === "Landmass"
              ? "landmass"
              : "field-match";
      out.push({
        id: `sm-${n}`,
        mode: "standard",
        category: "matching",
        group,
        label,
        icon,
        kind,
        poi: poi ?? undefined,
        adminRank: isAdmin ? Number(label[0]) : undefined,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Standard · Measuring
// ---------------------------------------------------------------------------
const STD_MEASURE_GROUPS: Array<[string, Array<[string, PoiKey | null, string]>]> = [
  [
    "Transit",
    [
      ["A commercial airport", "airport", "✈️"],
      ["A high-speed train line", null, "🚄"],
      ["A rail station", "rail-station", "🚉"],
    ],
  ],
  [
    "Borders",
    [
      ["An international border", null, "🌍"],
      ["A 1st admin. division border", null, "🗺️"],
      ["A 2nd admin. division border", null, "📍"],
    ],
  ],
  [
    "Natural",
    [
      ["Sea level", null, "🌊"],
      ["A body of water", null, "💧"],
      ["A coastline", null, "🏖️"],
      ["A mountain", "mountain", "⛰️"],
      ["A park", "park", "🌳"],
    ],
  ],
  [
    "Places of interest",
    [
      ["An amusement park", "amusement-park", "🎢"],
      ["A zoo", "zoo", "🦁"],
      ["An aquarium", "aquarium", "🐠"],
      ["A golf course", "golf-course", "⛳"],
      ["A museum", "museum", "🏛️"],
      ["A movie theater", "movie-theater", "🎬"],
    ],
  ],
  [
    "Public utilities",
    [
      ["A hospital", "hospital", "🏥"],
      ["A library", "library", "📚"],
      ["A foreign consulate", "consulate", "🛂"],
    ],
  ],
];

function standardMeasuring(): QuestionDef[] {
  const out: QuestionDef[] = [];
  let n = 0;
  for (const [group, items] of STD_MEASURE_GROUPS) {
    for (const [label, poi, icon] of items) {
      n++;
      const kind: QuestionDef["kind"] =
        poi
          ? "poi-measure"
          : label === "A body of water"
            ? "water-measure"
            : label === "Sea level"
              ? "elevation-measure"
              : label === "A 1st admin. division border"
                ? "admin-border"
                : label === "A 2nd admin. division border"
                  ? "admin-border"
                  : "field-measure";
      out.push({
        id: `smeas-${n}`,
        mode: "standard",
        category: "measuring",
        group,
        label,
        icon,
        kind,
        poi: poi ?? undefined,
        adminRank: kind === "admin-border" ? (label.startsWith("A 1st") ? 1 : 2) : undefined,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Standard · Radar / Thermometer / Tentacles
// ---------------------------------------------------------------------------
function radarDefs(mode: Mode, options: DistanceOption[]): QuestionDef[] {
  const out: QuestionDef[] = options.map((o) => ({
    id: `${mode === "expert" ? "ex" : "st"}-radar-${o.id}`,
    mode,
    category: "radar",
    group: o.sizes?.includes("large") && mode === "expert" ? "Large games" : mode === "expert" ? "All games" : "All distances",
    label: o.imperial.label,
    icon: "📡",
    kind: "radar",
    distId: o.id,
    sizes: o.sizes,
  }));
  if (mode === "standard") {
    out.push({
      id: "st-radar-custom",
      mode,
      category: "radar",
      group: "All distances",
      label: "Choose any distance",
      icon: "🎯",
      kind: "radar",
      custom: true,
    });
  }
  return out;
}

function thermoDefs(mode: Mode, options: DistanceOption[]): QuestionDef[] {
  return options.map((o) => ({
    id: `${mode === "expert" ? "ex" : "st"}-thermo-${o.id}`,
    mode,
    category: "thermometer",
    group:
      mode === "standard"
        ? o.sizes?.includes("large")
          ? "Large games"
          : o.sizes
            ? "Medium & large games"
            : "All games"
        : o.sizes?.[0] === "large"
          ? "Large games"
          : o.sizes?.[0] === "medium"
            ? "Medium games"
            : "Small games",
    label: o.imperial.label,
    icon: "🌡️",
    kind: "thermometer",
    distId: o.id,
    sizes: o.sizes,
  }));
}

function standardTentacles(): QuestionDef[] {
  const items: Array<[string, PoiKey | undefined, string, "near" | "far", GameSize[], string]> = [
    ["Museums", "museum", "🏛️", "near", ["medium", "large"], "Within 1 mi · museums"],
    ["Libraries", "library", "📚", "near", ["medium", "large"], "Within 1 mi · libraries"],
    ["Movie theaters", "movie-theater", "🎬", "near", ["medium", "large"], "Within 1 mi · movie theaters"],
    ["Hospitals", "hospital", "🏥", "near", ["medium", "large"], "Within 1 mi · hospitals"],
    ["Metro lines", undefined, "🚇", "far", ["large"], "Within 15 mi · metro lines"],
    ["Zoos", "zoo", "🦁", "far", ["large"], "Within 15 mi · zoos"],
    ["Aquariums", "aquarium", "🐠", "far", ["large"], "Within 15 mi · aquariums"],
    ["Amusement parks", "amusement-park", "🎢", "far", ["large"], "Within 15 mi · amusement parks"],
  ];
  return items.map(([label, poi, icon, radius, sizes, group], i) => ({
    id: `st-tent-${i + 1}`,
    mode: "standard" as const,
    category: "tentacles" as const,
    group,
    label,
    icon,
    kind: poi ? ("tentacle" as const) : ("metro-tentacle" as const),
    poi,
    distId: (radius === "near" ? TENTACLE_RADIUS_NEAR : TENTACLE_RADIUS_FAR).id,
    sizes,
  }));
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------
interface PhotoSpec {
  id: string;
  icon: string;
  label: string;
  description: string;
  sizes?: GameSize[];
}

const STD_PHOTOS: Array<{ group: string; items: PhotoSpec[] }> = [
  {
    group: "All games",
    items: [
      { id: "tree", icon: "🌳", label: "A tree", description: "Must include the entire tree." },
      { id: "sky", icon: "☁️", label: "The sky", description: "Place your phone on the ground and shoot directly up." },
      { id: "you", icon: "🤳", label: "Yourself (a selfie)", description: "Selfie mode. Arm parallel to the ground, fully extended." },
      { id: "widest-street", icon: "🛣️", label: "The widest street", description: "Must include both sides of the street." },
      { id: "tallest-structure", icon: "🏙️", label: "The tallest structure in your sightline", description: "Tallest from your current perspective. Include the top and both sides; the top must be in the upper third of the frame." },
      { id: "building-from-station", icon: "🚉", label: "Any building visible from your transit station", description: "Stand directly outside a station entrance. Include the roof, both sides, and put the top in the upper third of the frame." },
    ],
  },
  {
    group: "Medium & large games",
    items: [
      { id: "tallest-building", icon: "🏢", label: "The tallest building visible from your station", description: "From any station entrance entrance; include roof, both sides, top in the upper third.", sizes: ["medium", "large"] },
      { id: "trace-street", icon: "🗺️", label: "A trace of your nearest street or path", description: "The street must be visible on your mapping app. Trace it from intersection to intersection.", sizes: ["medium", "large"] },
      { id: "two-buildings", icon: "🏘️", label: "Two buildings", description: "Include the bottom and up to four stories of each.", sizes: ["medium", "large"] },
      { id: "restaurant-interior", icon: "🍽️", label: "A restaurant interior", description: "No zoom. Take it through the window from outside the restaurant.", sizes: ["medium", "large"] },
      { id: "train-platform", icon: "🚆", label: "A train platform", description: "Include a 5 × 5 ft section with three distinct elements.", sizes: ["medium", "large"] },
      { id: "park", icon: "🌲", label: "A park", description: "No zoom, phone perpendicular to the ground. Stand 5 ft from any obstruction.", sizes: ["medium", "large"] },
      { id: "grocery-aisle", icon: "🛒", label: "A grocery store aisle", description: "No zoom. Stand at the end of the aisle and shoot straight down it.", sizes: ["medium", "large"] },
      { id: "place-of-worship", icon: "🏛️", label: "A place of worship", description: "Include a 5 × 5 ft section with three distinct elements.", sizes: ["medium", "large"] },
    ],
  },
  {
    group: "Large games only",
    items: [
      { id: "streets-traced", icon: "🗺️", label: "½ mile of streets traced", description: "Continuous, including 5 turns, no doubling back. Send it north–south oriented. Streets must appear on your mapping app.", sizes: ["large"] },
      { id: "tallest-mountain", icon: "⛰️", label: "The tallest mountain visible from your station", description: "Tallest from your perspective. Max 3× zoom. Put the top in the upper third of the frame.", sizes: ["large"] },
      { id: "body-of-water", icon: "💧", label: "The biggest body of water in your zone", description: "Max 3× zoom. Include both sides of the water or the horizon.", sizes: ["large"] },
      { id: "five-buildings", icon: "🏙️", label: "Five buildings", description: "Include the bottom and up to four stories of each.", sizes: ["large"] },
    ],
  },
];

const EXPERT_PHOTOS: Array<{ group: string; items: PhotoSpec[] }> = [
  {
    group: "All games",
    items: [
      { id: "sky-timelapse", icon: "☁️", label: "A 5-minute timelapse of the sky", description: "Frame must be 75% sky. 5-minute timelapse, 0.5× lens." },
      { id: "nearest-street", icon: "🛣️", label: "Your nearest street", description: "Include both sides of the street." },
      { id: "selfie-above", icon: "🤳", label: "A selfie from above", description: "Hold your arm directly above you, phone parallel to the ground. Default lens." },
      { id: "three-trees", icon: "🌳", label: "The three trees nearest to your station", description: "Shoot from any station entrance. Include each full tree. May take multiple photos." },
      { id: "selfie-front", icon: "🤳", label: "A selfie in front", description: "Hold your arm directly in front of you, phone perpendicular to the ground. Default lens." },
      { id: "selfie-below", icon: "🤳", label: "A selfie from below", description: "Hold your arm directly below you, phone parallel to the ground. Default lens. You can't take up more than 20% of the frame." },
      { id: "tallest-structure", icon: "🏙️", label: "The tallest structure in your sightline", description: "Include the top in the upper third of the frame and the full width." },
      { id: "tallest-building", icon: "🏢", label: "The tallest building above 3 stories visible from your station", description: "Shoot from any entrance. Include roof, full width, top in the upper third." },
      { id: "random-location", icon: "🎲", label: "A photo from a random location", description: "Roll a random direction and distance from your station, walk there, face a random direction, and take the photo." },
      { id: "building-from-station", icon: "🚉", label: "Any building visible from your station", description: "Shoot from any station entrance. Include bottom, full width, and up to four stories." },
    ],
  },
  {
    group: "Medium & large games",
    items: [
      { id: "widest-street", icon: "🛣️", label: "The widest street", description: "Shoot across the street, perpendicular to the ground at eye level. Use the 0.5× lens.", sizes: ["medium", "large"] },
      { id: "station-platform", icon: "🚆", label: "A transit station platform", description: "Shoot perpendicular to the ground at eye level. Max 2× zoom.", sizes: ["medium", "large"] },
      { id: "roundabout", icon: "🔄", label: "A roundabout", description: "Shoot from anywhere on the roundabout perimeter facing its center. 0.5× lens.", sizes: ["medium", "large"] },
      { id: "coastline", icon: "🏖️", label: "A coastline", description: "Must include where water touches land and the horizon if possible. Max 3× zoom.", sizes: ["medium", "large"] },
      { id: "inland-water", icon: "💧", label: "The largest inland body of water", description: "Include both sides of the water or the horizon. Max 3× zoom.", sizes: ["medium", "large"] },
      { id: "three-buildings", icon: "🏘️", label: "Three buildings visible from your station", description: "From any station entrance. Include bottom, full width, and up to four stories.", sizes: ["medium", "large"] },
    ],
  },
  {
    group: "Large games only",
    items: [
      { id: "station-interior", icon: "🚉", label: "Your station's interior", description: "Include as much of the largest interior space as possible. 0.5× lens.", sizes: ["large"] },
      { id: "sports-field", icon: "🏟️", label: "A sports field", description: "Shoot from the field edge toward the center. Default lens.", sizes: ["large"] },
      { id: "every-rail-stop", icon: "🚏", label: "Every rail stop in your zone except your station", description: "Shoot each station's entrance, showing some doorframe or opening.", sizes: ["large"] },
      { id: "tallest-mountain", icon: "⛰️", label: "The tallest mountain visible from your station", description: "From any entrance. Tallest from your perspective. Max 3× zoom, top in the upper third.", sizes: ["large"] },
    ],
  },
];

function photoDefs(mode: Mode, groups: Array<{ group: string; items: PhotoSpec[] }>): QuestionDef[] {
  const out: QuestionDef[] = [];
  for (const g of groups) {
    for (const p of g.items) {
      out.push({
        id: `${mode === "expert" ? "ex" : "st"}-photo-${p.id}`,
        mode,
        category: "photo",
        group: g.group,
        label: p.label,
        icon: p.icon,
        kind: "photo",
        photoKey: p.id,
        description: p.description,
        sizes: p.sizes,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Expert · Matching, Radar, Thermometer, Weather
// ---------------------------------------------------------------------------
const EXP_MATCH_GROUPS: Array<[string, Array<[string, PoiKey | null, string, "field" | "coord-lat" | "coord-lng" | "admin" | "country"]>]> = [
  [
    "Administrative & settlements",
    [
      ["1st admin. division", null, "🗺️", "admin"],
      ["2nd admin. division", null, "📍", "admin"],
      ["3rd admin. division", null, "🏙️", "admin"],
      ["4th admin. division", null, "🏘️", "admin"],
      ["Foreign country", null, "🌍", "country"],
      ["Major city", "major-city", "🌆", "field"],
    ],
  ],
  [
    "Coordinates",
    [
      ["Degree of latitude", null, "↕️", "coord-lat"],
      ["Degree of longitude", null, "↔️", "coord-lng"],
    ],
  ],
  [
    "Natural",
    [
      ["Landmass", null, "🏝️", "field"],
      ["Elevation band", null, "⛰️", "field"],
      ["Terrestrial ecoregion", null, "🌿", "field"],
      ["Major body of water", null, "🌊", "field"],
    ],
  ],
  [
    "Transit",
    [
      ["Commercial airport", "airport", "✈️", "field"],
      ["Transit line", null, "🚆", "field"],
    ],
  ],
  [
    "Places of interest",
    [
      ["Park", "park", "🌳", "field"],
      ["Movie theater", "movie-theater", "🎬", "field"],
      ["Zoo or aquarium", "zoo-or-aquarium", "🦁", "field"],
      ["Golf course", "golf-course", "⛳", "field"],
      ["Museum", "museum", "🏛️", "field"],
    ],
  ],
  [
    "Public utilities",
    [
      ["Hospital", "hospital", "🏥", "field"],
      ["Library", "library", "📚", "field"],
    ],
  ],
];

function expertMatching(): QuestionDef[] {
  const out: QuestionDef[] = [];
  let n = 0;
  for (const [group, items] of EXP_MATCH_GROUPS) {
    for (const [label, poi, icon, type] of items) {
      n++;
      const isAdmin = type === "admin";
      const isCountry = type === "country";
      const kind: QuestionDef["kind"] =
        type === "coord-lat" || type === "coord-lng"
          ? "coord-match"
          : isAdmin || isCountry
            ? "admin-match"
            : poi
              ? "poi-match"
              : label === "Landmass"
                ? "landmass"
                : label === "Major body of water"
                  ? "water-match"
                  : "field-match";
      out.push({
        id: `em-${n}`,
        mode: "expert",
        category: "matching",
        group,
        label,
        icon,
        kind,
        poi: poi ?? undefined,
        axis: type === "coord-lat" ? "lat" : type === "coord-lng" ? "lng" : undefined,
        adminRank: isAdmin ? Number(label[0]) : isCountry ? 0 : undefined,
      });
    }
  }
  return out;
}

function weatherDefs(): QuestionDef[] {
  return (Object.keys(WEATHER_META) as WeatherKey[]).map((key) => ({
    id: `ex-weather-${key}`,
    mode: "expert" as const,
    category: "weather" as const,
    group: "All games",
    label: WEATHER_META[key].label,
    icon: WEATHER_META[key].icon,
    kind: "weather" as const,
    weather: key,
  }));
}

// ---------------------------------------------------------------------------
// Public catalog
// ---------------------------------------------------------------------------
const standardDefs: QuestionDef[] = [
  ...standardMatching(),
  ...standardMeasuring(),
  ...radarDefs("standard", RADAR_STANDARD),
  ...thermoDefs("standard", THERMO_STANDARD),
  ...standardTentacles(),
  ...photoDefs("standard", STD_PHOTOS),
];

const expertDefs: QuestionDef[] = [
  ...expertMatching(),
  ...radarDefs("expert", RADAR_EXPERT),
  ...thermoDefs("expert", THERMO_EXPERT),
  ...weatherDefs(),
  ...photoDefs("expert", EXPERT_PHOTOS),
];

export const ALL_DEFS: QuestionDef[] = [...standardDefs, ...expertDefs];

export function categoryOrder(mode: Mode): Category[] {
  return mode === "expert"
    ? ["radar", "matching", "thermometer", "weather", "photo"]
    : ["radar", "thermometer", "matching", "measuring", "tentacles", "photo"];
}

export function getDefsFor(mode: Mode, size: GameSize, category?: Category): QuestionDef[] {
  const src = mode === "expert" ? expertDefs : standardDefs;
  return src.filter((d) => (!category || d.category === category) && (!d.sizes || d.sizes.includes(size)));
}

export function findDef(id: string, mode: Mode): QuestionDef | undefined {
  return (mode === "expert" ? expertDefs : standardDefs).find((d) => d.id === id);
}

export function getPrompt(def: QuestionDef, units: Units, customLabel?: string): string {
  return promptFor(def, units, customLabel);
}

export function distOptionFor(def: QuestionDef): DistanceOption | undefined {
  return def.distId ? D[def.distId] : undefined;
}

export function distanceForDef(def: QuestionDef, units: Units): { meters: number; label: string } | undefined {
  const o = distOptionFor(def);
  if (!o) return undefined;
  return o[units];
}

export function photoQuestionCount(mode: Mode, size: GameSize): number {
  return getDefsFor(mode, size, "photo").length;
}

/** All repeatable "exact question" keys, including parameter choices. */
export function askKeyFor(def: QuestionDef, units: Units, customMeters?: number, customLabel?: string): string {
  if (def.custom) {
    const m = customMeters ?? (units === "metric" ? 2000 : 1609.344);
    return `${def.id}:${Math.round(m)}:${customLabel ?? ""}`;
  }
  if (def.distId) return `${def.id}:${Math.round(D[def.distId][units].meters)}`;
  return def.id;
}

export function isAutoComputableKind(kind: QuestionDef["kind"], hasPoi: boolean): boolean {
  switch (kind) {
    case "radar":
    case "thermometer":
    case "coord-match":
    case "admin-match":
    case "weather":
    case "station-name-length":
    case "landmass":
    case "water-match":
    case "water-measure":
    case "elevation-measure":
    case "admin-border":
    case "metro-tentacle":
      return true;
    case "poi-match":
    case "poi-measure":
      return hasPoi;
    case "tentacle":
      return hasPoi;
    default:
      return false;
  }
}

export { optionApplies };

export interface AnswerOptionPreview {
  label: string;
  hint: string;
  tone: "positive" | "negative" | "neutral";
}

/**
 * Human-readable preview of the possible answers for a question, shown before asking so
 * the seekers know exactly what the hider can answer (e.g. Higher / Lower / Equal for wind
 * speed, Yes / No for matching questions, Closer / Further for measuring).
 */
export function answerOptionsPreview(
  pending: Pick<PendingQuestion, "kind" | "label" | "params">,
  opts: { adminSeekerName?: string | null } = {},
): AnswerOptionPreview[] {
  const pos = (label: string, hint: string): AnswerOptionPreview => ({ label, hint, tone: "positive" });
  const neg = (label: string, hint: string): AnswerOptionPreview => ({ label, hint, tone: "negative" });
  const neutral = (label: string, hint: string): AnswerOptionPreview => ({ label, hint, tone: "neutral" });
  const poi = pending.params.poiKey ? POI_META[pending.params.poiKey] : null;
  const poiName = poi ? poi.label.toLowerCase() : "feature";

  switch (pending.kind) {
    case "radar": {
      const d = pending.params.radiusLabel;
      return [
        pos("Yes", d ? `Hider is within ${d} of the seekers` : "Hider is inside the radar radius"),
        neg("No", d ? `Hider is farther than ${d} from the seekers` : "Hider is outside the radar radius"),
      ];
    }
    case "thermometer":
      return [
        pos("Hotter", "Hider is closer to the seekers' new spot than before they moved"),
        neg("Colder", "Hider is farther from the seekers' new spot than before"),
      ];
    case "coord-match": {
      const axis = pending.params.axis === "lng" ? "longitude" : "latitude";
      return [pos("Yes", `Hider is in the same degree of ${axis} as the seekers`), neg("No", `Hider is in a different degree of ${axis}`)];
    }
    case "admin-match": {
      const rank = pending.params.adminRank ?? 0;
      const what = rank === 0 ? "country" : `${ordinal(rank)} admin division`;
      const yours = opts.adminSeekerName ? ` (yours: ${opts.adminSeekerName})` : "";
      return [pos("Yes", `Hider's ${what} is the same as yours${yours}`), neg("No", `Hider's ${what} is different from yours${yours}`)];
    }
    case "station-name-length":
      return [
        pos("Yes", "Hider's station name has the same number of characters as the seekers' nearest station"),
        neg("No", "Hider's station name is a different length"),
      ];
    case "transit-line":
      return [
        pos("Yes", "The seekers' nearest transit line stops at the hider's station"),
        neg("No", "The seekers' nearest transit line does not stop at the hider's station"),
      ];
    case "landmass":
      return [pos("Yes", "Hider is on the same island or the mainland as the seekers"), neg("No", "Hider is on a different island or the mainland")];
    case "water-match":
      return [pos("Yes", "Hider's nearest major body of water is the same as yours"), neg("No", "Hider's nearest major body of water is different")];
    case "water-measure":
      return [pos("Closer", "Hider is closer to a named body of water than the seekers are"), neg("Further", "Hider is farther from every named body of water")];
    case "elevation-measure":
      return [pos("Closer", "Hider's elevation is closer to sea level than the seekers'"), neg("Further", "Hider's elevation is farther from sea level than the seekers'")];
    case "admin-border": {
      const rank = pending.params.adminRank ?? 1;
      return [
        pos("Closer", `Hider is closer to a ${ordinal(rank)} admin division border than the seekers`),
        neg("Further", `Hider is farther from every ${ordinal(rank)} admin division border`),
      ];
    }
    case "poi-match":
      return [
        pos("Yes · same", `Hider's nearest ${poiName} is the same as the seekers' nearest ${poiName}`),
        neg("No · different", `Hider's nearest ${poiName} is a different ${poiName}`),
      ];
    case "poi-measure":
      return [
        pos("Closer", `Hider is closer to the nearest ${poiName} than the seekers are`),
        neg("Further", `Hider is farther from the nearest ${poiName} than the seekers are`),
      ];
    case "metro-tentacle":
      return [
        pos("Named line", "Hider is within reach and nearest to a metro line — the hider names that line"),
        neg("Outside reach", "Hider is farther than the reach distance from the seekers"),
        neutral("Null", "Hider is within reach, but no metro line is within reach of the seekers"),
      ];
    case "tentacle":
      if (!pending.params.poiKey) {
        return [pos("Within reach", "Hider is inside the reach distance"), neg("Not within reach", "Hider is farther than the reach distance")];
      }
      return [
        pos(`Named ${poiName}`, `Hider is within reach and nearest to a ${poiName} — the hider names it`),
        neg("Outside reach", "Hider is farther than the reach distance from the seekers"),
        neutral("Null", `Hider is within reach, but no ${poi ? poi.plural : "matching features"} are within reach`),
      ];
    case "weather": {
      const meta = pending.params.weatherKey ? WEATHER_META[pending.params.weatherKey] : null;
      const metric = meta?.metricLabel ?? "reading";
      return [
        pos("Higher", `Hider's ${metric} reads higher than the seekers'`),
        neg("Lower", `Hider's ${metric} reads lower than the seekers'`),
        neutral("Equal", `Both ${metric} readings match within the tie tolerance`),
      ];
    }
    case "field-match":
      if (pending.label === "Transit line") {
        return [
          pos("Yes, it stops there", "The seekers' nearest transit line stops at the hider's station"),
          neg("No, it doesn't stop there", "It does not stop at the hider's station"),
        ];
      }
      return [pos("Yes, same", `Hider's ${pending.label.toLowerCase()} matches yours`), neg("No, different", `Hider's ${pending.label.toLowerCase()} is different from yours`)];
    case "field-measure": {
      const target = pending.label.startsWith("A ") || pending.label.startsWith("An ") ? pending.label.toLowerCase() : `the ${pending.label.toLowerCase()}`;
      return [pos("Closer", `Hider is closer to ${target} than the seekers are`), neg("Further", `Hider is farther from ${target} than the seekers are`)];
    }
    case "photo":
      return [neutral("Photo sent", "The hider sends the requested photo"), neutral("Can't answer", "The subject isn't available in the hider's zone")];
    default:
      return [];
  }
}
