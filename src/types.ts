import type { BoundaryRing } from "./lib/boundary";

export type Mode = "standard" | "expert";

/** Top-level way to play: real two-device game, solo practice with travel time, or the free sandbox. */
export type PlayMode = "play" | "try" | "sandbox";
export type GameSize = "small" | "medium" | "large";
export type Units = "imperial" | "metric";
export type Role = "seeker" | "hider";
export type Phase = "seeking" | "moving" | "endgame" | "ended";

/** Snapshot saved when the seekers start the endgame from inside the hider's zone. */
export interface EndgameState {
  startedAtSec: number;
  zoneCenter: LatLng;
  zoneRadiusM: number;
  stationId: string | null;
  /** Exact seekers' coordinates at entry (not snapped to a station). */
  seekerAtEntry: LatLng;
}

export type Category =
  | "matching"
  | "measuring"
  | "radar"
  | "thermometer"
  | "tentacles"
  | "photo"
  | "weather";

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Bounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface DistValue {
  label: string;
  meters: number;
}

export interface DistanceOption {
  id: string;
  imperial: DistValue;
  metric: DistValue;
  sizes?: GameSize[];
}

export type PoiKey =
  | "airport"
  | "park"
  | "amusement-park"
  | "zoo"
  | "aquarium"
  | "zoo-or-aquarium"
  | "golf-course"
  | "museum"
  | "movie-theater"
  | "hospital"
  | "library"
  | "consulate"
  | "mountain"
  | "rail-station"
  | "major-city";

export type WeatherKey = "temperature" | "humidity" | "wind" | "rain" | "air";

export type TransitKind = "rail" | "subway" | "tram" | "bus" | "ferry" | "aerial" | "other";

export interface TransitStation {
  id: string;
  name: string;
  lat: number;
  lng: number;
  kind: TransitKind;
  /** For trams: express/light-rail stations vs ordinary on-street tram stops. */
  tramService?: "express" | "street";
  operator?: string;
}

export interface AdminArea {
  level: number;
  id: string;
  name: string;
}

export type QuestionKind =
  | "poi-match"
  | "poi-measure"
  | "station-name-length"
  | "transit-line"
  | "landmass"
  | "water-match"
  | "water-measure"
  | "elevation-measure"
  | "admin-border"
  | "metro-tentacle"
  | "field-match"
  | "field-measure"
  | "coord-match"
  | "admin-match"
  | "radar"
  | "thermometer"
  | "tentacle"
  | "photo"
  | "weather";

export interface QuestionDef {
  id: string;
  mode: Mode;
  category: Category;
  group: string;
  label: string;
  icon: string;
  kind: QuestionKind;
  sizes?: GameSize[];
  poi?: PoiKey;
  axis?: "lat" | "lng";
  /** For radar / thermometer / tentacles: id in DIST_OPTIONS */
  distId?: string;
  weather?: WeatherKey;
  photoKey?: string;
  description?: string;
  /** 0 = country (admin_level 2); 1–4 = Nth mapped administrative division. */
  adminRank?: number;
  /** Custom radar distance (Standard only) */
  custom?: boolean;
}

export interface PoiFeature {
  id: string;
  name: string;
  lat: number;
  lng: number;
}

/** One administrative division highlighted on the map for an admin-matching question. */
export interface AdminDivisionPreview {
  id: string;
  name: string;
  level: number;
  isSeeker?: boolean;
  rings: BoundaryRing[];
  labelAt?: LatLng;
}

export interface WeatherTable {
  bounds: Bounds;
  k: number;
  values: Record<WeatherKey, number[]>;
}

export interface PendingQuestion {
  id: string;
  defId: string;
  mode: Mode;
  category: Category;
  kind: QuestionKind;
  group: string;
  label: string;
  icon: string;
  prompt: string;
  at: LatLng;
  from?: LatLng;
  askedAtSec: number;
  /** How many times this exact question was already asked (Standard repeat pricing). */
  repeatCount: number;
  askKey: string;
  isReplacement?: boolean;
  params: {
    radiusM?: number;
    radiusLabel?: string;
    distanceM?: number;
    distanceLabel?: string;
    poiKey?: PoiKey;
    weatherKey?: WeatherKey;
    axis?: "lat" | "lng";
    adminRank?: number;
    photoKey?: string;
    description?: string;
    custom?: boolean;
  };
}

/**
 * Exact, serializable spatial rule for the impossible-area overlay. Every rule is drawn as
 * true vector geometry on a screen-resolution canvas (no geographic raster grid).
 */
export type AreaOp =
  /** Circle around `center`; `keepInside` keeps the disc, otherwise the outside. */
  | { kind: "radar"; center: LatLng; radiusM: number; keepInside: boolean }
  /** Half-plane of points closer to `to` than `from` (or the opposite). */
  | { kind: "thermometer"; from: LatLng; to: LatLng; keepHotter: boolean }
  /** Integer latitude/longitude degree band. */
  | { kind: "coord"; axis: "lat" | "lng"; floor: number; same: boolean }
  /** Union of polygons; each polygon is an array of rings (outer ring + holes, even-odd fill). */
  | { kind: "polygons"; polygons: LatLng[][][]; keepInside: boolean }
  /** Distance buffer: all points within `radiusM` of any path segment or point (or outside it). */
  | { kind: "buffer"; paths: LatLng[][]; points: LatLng[]; radiusM: number; keepInside: boolean };

/** A colored map region showing where one possible answer option would be true. */
export interface PreviewArea {
  /** Option label, matching the "Possible answers" preview. */
  option: string;
  color: string;
  /** Area rules intersected to form this region (same semantics as the impossible-area ops). */
  ops: AreaOp[];
  opacity?: number;
}

export interface AnswerComputation {
  answer: string;
  label: string;
  detail: string;
  negative: boolean;
  keep: (lat: number, lng: number, index: number) => boolean;
  /** Exact area rules (circles, half-planes, polygons, distance buffers) intersected in order. */
  areaOps?: AreaOp[];
  rewardOverride?: { draw: number; keep: number };
  dataNote?: string;
  /** Optional extra chop radius limitation is handled inside keep. */
}

export type LogStatus = "answered" | "vetoed" | "randomized" | "move" | "info";

export interface QuestionRecord {
  id: string;
  category: Category | "system";
  kind: QuestionKind | "system";
  icon: string;
  prompt: string;
  shortLabel: string;
  askKey?: string;
  status: LogStatus;
  answer?: string;
  answerLabel?: string;
  detail?: string;
  eliminated?: number;
  remainingBefore?: number;
  remainingAfter?: number;
  reward?: { draw: number; keep: number } | null;
  atSec: number;
}

export interface PendingDraw {
  id: string;
  cards: string[];
  keep: number;
  allowedKeepKinds?: CardKind[];
  allowUnlimitedTimeBonuses?: boolean;
  source: string;
  rewardIndex: number;
  rewardTotal: number;
}

export type CardKind = "time" | "powerup" | "curse";

export type PowerKind =
  | "veto"
  | "randomize"
  | "discard-draw"
  | "expand"
  | "duplicate"
  | "move";

export type CurseBlock = "none" | "questions" | "transit" | "both";

export type CurseCost =
  | { kind: "none" }
  | { kind: "discard"; n: number }
  | { kind: "discard-hand" }
  | { kind: "discard-kind"; cardKind: CardKind }
  | { kind: "discard-non-time" }
  | { kind: "roll"; safe: "even" | "high" }
  | { kind: "free-question" }
  | { kind: "manual"; text: string }
  | { kind: "reduce-hand"; by: number };

export type CurseSpecial =
  | "drained-brain"
  | "spotty-memory"
  | "overflowing-chalice"
  | "free-question"
  | "pocketwatch"
  | "sandman"
  | "urban-explorer";

export interface CurseInfo {
  /** "cleared" = task-based, "timed" = minutes, "rest" = rest of round, "none" = instant flag */
  duration: "cleared" | "timed" | "rest" | "none";
  minutes?: [number, number, number];
  block: CurseBlock;
  bonus?: [number, number, number];
  bonusLabel?: string;
  special?: CurseSpecial;
  notEndgame?: boolean;
}

export interface CardDef {
  id: string;
  kind: CardKind;
  title: string;
  /** One-line card-face summary, with {n} placeholders filled from values. */
  text: string;
  /** Sized values used by {0}, {1}… placeholders: a number, or one triple per placeholder. */
  values?: Array<number | [number, number, number]>;
  minutes?: [number, number, number];
  count: number;
  /** "base" = standard deck, "expert" = Expert Mode deck, "both" = included in both */
  deck: "base" | "expert" | "both";
  icon: string;
  power?: PowerKind;
  powerDraw?: { discard: number; draw: number };
  cost?: CurseCost;
  /** Cost with size-dependent numbers, e.g. "Seekers are at least {0} mi away." */
  costText?: string;
  costValues?: [number, number, number];
  curse?: CurseInfo;
}

export interface HandCard {
  uid: string;
  defId: string;
  isCopy?: boolean;
}

export interface ActiveCurse {
  id: string;
  defId: string;
  title: string;
  icon: string;
  text: string;
  block: CurseBlock;
  special?: CurseSpecial;
  category?: Category;
  expiresAtSec?: number;
  charges?: number;
  bonus?: { minutes: number; label: string; claimed: boolean };
  clearable: boolean;
}

export interface GameConfig {
  mode: Mode;
  /** Play / Try / Sandbox (missing on old saved configs means Sandbox). */
  playMode?: PlayMode;
  /** In Play mode, the role chosen on this device (Seeker or Hider). */
  playRole?: Role;
  size: GameSize;
  units: Units;
  center: LatLng & { label: string };
  radiusKm: number;
  seekerStart: LatLng;
  hiderStart: LatLng;
  hiderName: string;
  seekerName: string;
  /** Which transit station types can be hiding locations (rail, subway, tram, bus, ferry, other). */
  transitTypes: TransitKind[];
  /** When present, the playable area is this city/region boundary instead of a circle. */
  boundary?: BoundaryRing[];
  boundaryName?: string;
  boundaryOsmId?: number;
  /** Padded bounding box of the boundary, used for the overlay image and map fit. */
  boundaryBounds?: Bounds;
  boundaryAreaSqMi?: number;
  /** True when the size was selected automatically from the city boundary + station count. */
  autoSize?: boolean;
}

export interface RoundResult {
  id: string;
  roundNumber: number;
  mode: Mode;
  size: GameSize;
  units: Units;
  hiderName: string;
  seekerName: string;
  placeLabel: string;
  baseSec: number;
  curseBonusMin: number;
  cardBonusMin: number;
  totalSec: number;
  reason: "found" | "gaveup";
  endedAt: number;
  hand: { defId: string; isCopy?: boolean }[];
}

export interface Toast {
  id: number;
  kind: "info" | "success" | "error" | "dice";
  title: string;
  message?: string;
}

export interface DraftSelection {
  defId: string;
}
