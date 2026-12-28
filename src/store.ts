import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";
import type {
  ActiveCurse,
  AdminDivisionPreview,
  AnswerComputation,
  AreaOp,
  Bounds,
  CardDef,
  Category,
  EndgameState,
  GameConfig,
  HandCard,
  LatLng,
  Mode,
  PendingDraw,
  PendingQuestion,
  Phase,
  PoiFeature,
  PreviewArea,
  QuestionRecord,
  Role,
  RoundResult,
  Toast,
  TransitKind,
  TransitStation,
} from "./types";
import { matchesTransitTypes, normalizeTransitTypes } from "./data/transit";
import { boundaryBounds, padBounds, pointInBoundary } from "./lib/boundary";
import {
  HAND_LIMIT,
  SIZE_META,
  boundsFor,
  countCells,
  decodeMask,
  encodeMask,
  formatClock,
  formatDistanceMeters,
  haversineMeters,
  inCircle,
  shuffle,
  uid,
} from "./lib/geo";
import {
  buildDeck,
  cardText,
  getCard,
  timeBonusSummary,
} from "./data/cards";
import {
  CATEGORY_META,
  categoryOrder,
  distanceForDef,
  findDef,
  getDefsFor,
  askKeyFor,
} from "./data/questions";
import { computeAnswer, rewardFor } from "./lib/solver";
import { pendingFromReplacement } from "./lib/pending";
import { ANSWER_WINDOW_MIN, TRY_ANSWER_PENALTY_MIN, VETO_RANDOMIZE_PENALTY_MIN } from "./data/playModes";

export interface BoardState {
  /** Square bounding box around the circular board (used by overlays and map fit). */
  bounds: Bounds;
  /** Transit stations inside the circular board. */
  stations: TransitStation[];
  /** Base64 bytes, one per station: 1 = still possible, 0 = chopped. */
  mask: string;
  /** Exact vector area rules for the impossible-area overlay (circles, half-planes, polygons, buffers). */
  areaOps?: AreaOp[];
  /** Station IDs manually ruled out by the seekers; their hiding zones are ruled out too. */
  manualRuledOut?: string[];
  /** Station IDs eliminated by answered questions (a manual toggle cannot reopen these). */
  autoRuledOut?: string[];
  /** Number of possible stations remaining. */
  remaining: number;
  /** Total number of stations inside the board. */
  total: number;
}

export interface MapPreview {
  kind: "radar" | "thermo" | "poi" | "admin" | "answer-areas";
  center?: LatLng;
  radiusM?: number;
  from?: LatLng;
  to?: LatLng;
  pois?: PoiFeature[];
  poisTruncated?: boolean;
  adminRank?: number;
  divisions?: AdminDivisionPreview[];
  /** Colored regions showing where each possible hider answer is true. */
  answerAreas?: PreviewArea[];
}

export interface Flags {
  handLimitDelta: number;
  freeNextQuestion: boolean;
}

export interface CastOptions {
  costCards?: string[];
  banCategory?: Category;
}

export type CastResult =
  | { ok: true; title: string; cast: boolean; rolled?: number; safe?: boolean }
  | { ok: false; error: string };

interface PersistedState {
  screen: "setup" | "game";
  config: GameConfig | null;
  phase: Phase;
  /** False until the hider presses “Start the game”: the clock stays at 0 and questions wait. */
  gameStarted: boolean;
  /** Snapshot of the endgame zone and the exact seekers' location when endgame started. */
  endgame: EndgameState | null;
  role: Role;
  autoAnswer: boolean;
  board: BoardState | null;
  seeker: LatLng;
  hider: LatLng;
  lastQuestionAt: LatLng | null;
  pendingQuestion: PendingQuestion | null;
  /** Station the hider is relocating away from during a Move. */
  moveFromStationId: string | null;
  draws: PendingDraw[];
  deck: string[];
  hand: HandCard[];
  discard: string[];
  activeCurses: ActiveCurse[];
  flags: Flags;
  bonusMinutes: number;
  elapsedSec: number;
  clockRunning: boolean;
  clockStartedAt: number | null;
  /** True when the clock was auto-paused only because a question is waiting for an answer. */
  pausedForQuestion: boolean;
  /** Play mode: wall-clock time (ms) when the clock should auto-pause if the question is still unanswered. */
  pendingPauseAt: number | null;
  history: QuestionRecord[];
  expertAsked: Partial<Record<Category, string[]>>;
  leaderboard: RoundResult[];
  roundNumber: number;
  lastResult: RoundResult | null;
  endModalOpen: boolean;
  selectedCategory: Category | null;
  selectedDefId: string | null;
  customDistance: string;
}

export interface GameStore extends PersistedState {
  busy: string | null;
  pickMode: "seeker" | "hider" | null;
  mapPreview: MapPreview | null;
  toasts: Toast[];

  newGame: (config: GameConfig, autoAnswer?: boolean, stations?: TransitStation[]) => boolean;
  /** Hider presses “Start the game”: starts the clock at 0 and locks the hideout. */
  startGame: () => boolean;
  resetToSetup: () => void;
  setRole: (role: Role) => void;
  setAutoAnswer: (v: boolean) => void;
  setPickMode: (m: "seeker" | "hider" | null) => void;
  selectCategory: (cat: Category) => void;
  selectDef: (id: string | null) => void;
  setCustomDistance: (v: string) => void;
  setMapPreview: (p: MapPreview | null) => void;
  setSeeker: (p: LatLng) => void;
  /** Try mode: add real travel time (minutes) to the round clock. */
  addTravelMinutes: (minutes: number) => void;
  setHider: (p: LatLng, opts?: { stationId?: string }) => boolean;
  toggleStationRuledOut: (stationId: string) => void;
  enterEndgame: () => boolean;
  askQuestion: (pq: PendingQuestion) => void;
  /** Auto-pause in Play mode once a pending question's 10/10/20-minute answer window runs out. */
  checkAnswerWindow: () => boolean;
  answerPending: (override?: string) => Promise<boolean>;
  vetoPending: () => boolean;
  randomizePending: () => boolean;
  keepDraw: (drawId: string, selected: number[]) => boolean;
  discardHandCard: (uid: string) => void;
  playExpand: (uid: string) => boolean;
  playDiscardDraw: (uid: string, discardUids: string[]) => boolean;
  playDuplicate: (uid: string, targetUid: string) => boolean;
  playMove: (uid: string) => boolean;
  confirmMove: () => void;
  castCurse: (uid: string, opts: CastOptions) => CastResult;
  clearCurse: (id: string) => void;
  claimCurseBonus: (id: string) => void;
  endRound: (reason: "found" | "gaveup") => void;
  pauseClock: () => void;
  resumeClock: () => void;
  closeEndModal: () => void;
  openEndModal: () => void;
  pushToast: (kind: Toast["kind"], title: string, message?: string) => void;
  dismissToast: (id: number) => void;
}

const DEFAULT_SEEKER: LatLng = { lat: 37.7749, lng: -122.4194 };
const DEFAULT_HIDER: LatLng = { lat: 37.779, lng: -122.411 };

function initialPersisted(): PersistedState {
  return {
    screen: "setup",
    config: null,
    phase: "seeking",
    gameStarted: false,
    endgame: null,
    role: "seeker",
    autoAnswer: true,
    board: null,
    seeker: DEFAULT_SEEKER,
    hider: DEFAULT_HIDER,
    lastQuestionAt: null,
    pendingQuestion: null,
    moveFromStationId: null,
    draws: [],
    deck: [],
    hand: [],
    discard: [],
    activeCurses: [],
    flags: { handLimitDelta: 0, freeNextQuestion: false },
    bonusMinutes: 0,
    elapsedSec: 0,
    clockRunning: false,
    clockStartedAt: null,
    pausedForQuestion: false,
    pendingPauseAt: null,
    history: [],
    expertAsked: {},
    leaderboard: [],
    roundNumber: 1,
    lastResult: null,
    endModalOpen: false,
    selectedCategory: null,
    selectedDefId: null,
    customDistance: "1",
  };
}

/**
 * Best-effort reconstruction of `gameStarted` for saved rounds from before that field was
 * persisted (or missing it). A saved game with any progress, history, pending question,
 * reward draw or stopped clock was already started by the hider.
 */
export function inferGameStarted(s: Record<string, unknown>): boolean {
  if (typeof s.gameStarted === "boolean") return s.gameStarted;
  if (s.screen !== "game") return false;
  const elapsed = typeof s.elapsedSec === "number" ? s.elapsedSec : 0;
  const history = Array.isArray(s.history) ? s.history.length : 0;
  const draws = Array.isArray(s.draws) ? s.draws.length : 0;
  const discard = Array.isArray(s.discard) ? s.discard.length : 0;
  return (
    s.phase !== "seeking" ||
    s.clockRunning === true ||
    s.clockStartedAt != null ||
    elapsed > 0 ||
    history > 0 ||
    s.pendingQuestion != null ||
    draws > 0 ||
    discard > 0
  );
}

// ---------------------------------------------------------------------------
// Derived helpers (pure, exported for UI & tests)
// ---------------------------------------------------------------------------
export function getElapsedSec(s: Pick<PersistedState, "elapsedSec" | "clockRunning" | "clockStartedAt">): number {
  const running = s.clockRunning && s.clockStartedAt ? Math.max(0, (Date.now() - s.clockStartedAt) / 1000) : 0;
  return s.elapsedSec + running;
}

export function stationIndexForPoint(stations: TransitStation[], p: LatLng, toleranceM = 8): number {
  let best = -1;
  let bestD = toleranceM;
  for (let i = 0; i < stations.length; i++) {
    const d = haversineMeters(stations[i], p);
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

export function currentStationOf(s: Pick<PersistedState, "board" | "hider">): TransitStation | null {
  if (!s.board) return null;
  const idx = stationIndexForPoint(s.board.stations, s.hider);
  return idx >= 0 ? s.board.stations[idx] : null;
}

export function nearestStationTo<T extends { lat: number; lng: number }>(stations: T[], p: LatLng, excludeId?: string): T | null {
  let best: T | null = null;
  let bestD = Infinity;
  for (const st of stations) {
    if (excludeId && (st as { id?: string }).id === excludeId) continue;
    const d = haversineMeters(st, p);
    if (d < bestD) {
      bestD = d;
      best = st;
    }
  }
  return best;
}

export function handLimitOf(s: Pick<PersistedState, "flags">): number {
  return Math.max(1, HAND_LIMIT + s.flags.handLimitDelta);
}

export function categoriesFor(mode: Mode, size: GameConfig["size"]): Category[] {
  return categoryOrder(mode).filter((c) => getDefsFor(mode, size, c).length > 0);
}

export function bannedCategoriesOf(s: Pick<PersistedState, "activeCurses">): Set<Category> {
  const out = new Set<Category>();
  for (const c of s.activeCurses) {
    if ((c.special === "drained-brain" || c.special === "spotty-memory") && c.category) out.add(c.category);
  }
  return out;
}

export function blockingCurseOf(s: Pick<PersistedState, "activeCurses">): ActiveCurse | null {
  return s.activeCurses.find((c) => c.block !== "none") ?? null;
}

export function activeSpecial(s: Pick<PersistedState, "activeCurses">, special: ActiveCurse["special"]): ActiveCurse | null {
  return s.activeCurses.find((c) => c.special === special) ?? null;
}

/** Questions already answered in the current Expert category cycle. */
export function expertAskedInCycle(
  s: Pick<PersistedState, "config" | "expertAsked">,
  category: Category,
): Set<string> {
  if (!s.config || s.config.mode !== "expert") return new Set();
  const defs = getDefsFor("expert", s.config.size, category).map((d) => d.id);
  const list = s.expertAsked[category] ?? [];
  const complete = defs.length > 0 && defs.every((id) => list.includes(id));
  return new Set(complete ? [] : list);
}

export function askBlockReason(s: PersistedState): string | null {
  if (s.screen !== "game" || !s.config) return "No game in progress.";
  if (s.phase === "seeking" && !s.gameStarted) return "The hider hasn't pressed “Start the game” yet.";
  if (s.phase === "moving") return "The hider is relocating — questions are paused.";
  if (s.phase === "ended") return "This round has ended.";
  if (s.pendingQuestion) return "The hider hasn't answered the last question yet.";
  if (s.draws.length > 0) return "Finish the reward draw first.";
  const blocking = blockingCurseOf(s);
  if (blocking) return `${blocking.title} is blocking questions until the hider clears it.`;
  if (s.hand.length > handLimitOf(s)) {
    return `The hider is over their hand limit (${s.hand.length}/${handLimitOf(s)}) and must discard first.`;
  }
  return null;
}

export function scoreRound(s: PersistedState): { baseSec: number; curseBonusMin: number; cardBonusMin: number; totalSec: number } {
  if (!s.config) return { baseSec: 0, curseBonusMin: 0, cardBonusMin: 0, totalSec: 0 };
  const { totalMin } = timeBonusSummary(s.hand, s.config.size);
  const baseSec = Math.floor(getElapsedSec(s));
  const curseBonusMin = s.bonusMinutes;
  return { baseSec, curseBonusMin, cardBonusMin: totalMin, totalSec: baseSec + curseBonusMin * 60 + totalMin * 60 };
}

function drawFrom(
  deckIn: string[],
  discardIn: string[],
  n: number,
  allowedKinds?: Array<"time" | "powerup" | "curse">,
): { drawn: string[]; deck: string[]; discard: string[] } {
  const deck = [...deckIn];
  let discard = [...discardIn];
  const drawn: string[] = [];
  const allowed = (id: string) => !allowedKinds || allowedKinds.includes(getCard(id).kind);
  let guard = 0;
  while (drawn.length < n && guard++ < 5000) {
    if (!deck.length) {
      const pool = allowedKinds ? discard.filter(allowed) : discard;
      if (!pool.length) break;
      deck.push(...shuffle(pool, Math.random));
      discard = [];
    }
    const id = deck.shift()!;
    if (!allowed(id)) {
      // Under Sandman, non-time cards are removed for the rest of the round.
      if (!allowedKinds) discard.push(id);
      continue;
    }
    drawn.push(id);
  }
  return { drawn, deck, discard };
}

function fail(error: string): CastResult {
  return { ok: false, error };
}

let resolving = false;
let toastSeq = 1;

// Browser storage persists between visits; Node tests fall back to an in-memory store.
const memoryStore = new Map<string, string>();
const fallbackStorage: StateStorage = {
  getItem: (name) => memoryStore.get(name) ?? null,
  setItem: (name, value) => {
    memoryStore.set(name, value);
  },
  removeItem: (name) => {
    memoryStore.delete(name);
  },
};

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------
export const useGame = create<GameStore>()(
  persist(
    (set, get) => ({
      ...initialPersisted(),
      busy: null,
      pickMode: null,
      mapPreview: null,
      toasts: [],

      newGame: (config, autoAnswer = true, stations = []) => {
        const transitTypes = normalizeTransitTypes(config.transitTypes);
        const playMode = config.playMode ?? "sandbox";
        // Play never auto-answers; Try always does; Sandbox follows the toggle.
        const resolvedAutoAnswer = playMode === "play" ? false : playMode === "try" ? true : autoAnswer;
        const hasBoundary = !!config.boundary?.length;
        const inside = stations.filter(
          (s) => (hasBoundary ? pointInBoundary(config.boundary!, s) : inCircle(config.center, config.radiusKm, s)) && matchesTransitTypes(s.kind, transitTypes),
        );
        if (!inside.length) {
          get().pushToast(
            "error",
            hasBoundary ? "No stations of the selected transit types in this city" : transitTypes.length && stations.length ? "No stations of the selected transit types" : "No transit stations inside the board",
            hasBoundary
              ? "Pick another city, switch to a circular board, or enable more transit types (trains, metro, trams, buses, ferries…)."
              : "Move or enlarge the circle, or enable more transit types (trains, metro, trams, buses, ferries…).",
          );
          return false;
        }
        const bounds = hasBoundary ? config.boundaryBounds ?? padBounds(boundaryBounds(config.boundary!)) : boundsFor(config.center, config.radiusKm);
        const total = inside.length;
        const cells = new Uint8Array(total).fill(1);
        const built = buildDeck(config.mode);
        const hand: HandCard[] = built.startingVeto ? [{ uid: uid("c"), defId: "power-veto" }] : [];
        const hiderStation = nearestStationTo(inside, config.hiderStart) ?? inside[0];
        set({
          screen: "game",
          config: { ...config, transitTypes, playMode },
          phase: "seeking",
          gameStarted: false,
          endgame: null,
          role: (playMode === "play" || playMode === "try") && config.playRole === "hider" ? "hider" : "seeker",
          autoAnswer: resolvedAutoAnswer,
          board: {
            bounds,
            stations: inside,
            mask: encodeMask(cells),
            areaOps: [],
            manualRuledOut: [],
            autoRuledOut: [],
            remaining: total,
            total,
          },
          seeker: { ...config.seekerStart },
          hider: { lat: hiderStation.lat, lng: hiderStation.lng },
          lastQuestionAt: null,
          pendingQuestion: null,
          moveFromStationId: null,
          draws: [],
          deck: built.deck,
          hand,
          discard: [],
          activeCurses: [],
          flags: { handLimitDelta: 0, freeNextQuestion: false },
          bonusMinutes: 0,
          elapsedSec: 0,
          clockRunning: false,
          clockStartedAt: null,
          pausedForQuestion: false,
          pendingPauseAt: null,
          history: [],
          expertAsked: {},
          roundNumber: get().leaderboard.length + 1,
          lastResult: null,
          endModalOpen: false,
          selectedCategory: categoryOrder(config.mode)[0],
          selectedDefId: null,
          customDistance: config.units === "metric" ? "2" : "1",
          busy: null,
          pickMode: null,
          mapPreview: null,
        });
        get().pushToast(
          "success",
          `${config.mode === "expert" ? "Expert Mode" : "Standard"} round started`,
          `${total} possible transit station${total === 1 ? "" : "s"}. ` +
            (config.mode === "expert"
              ? "You begin with a Veto in hand. Wrong yes/no guesses pay the hider double."
              : "The hider sets their hideout and presses Start the game to start the clock."),
        );
        return true;
      },

      startGame: () => {
        const s = get();
        if (!s.config || !s.board || s.screen !== "game") return false;
        if (s.phase !== "seeking" || s.gameStarted) return false;
        const now = Date.now();
        set({
          gameStarted: true,
          elapsedSec: 0,
          clockRunning: true,
          clockStartedAt: now,
          pausedForQuestion: false,
          pendingPauseAt: null,
          moveFromStationId: null,
          pickMode: null,
        });
        get().pushToast("success", "Game started — clock set to 0", "Your hideout is locked. Only a Move card can relocate you now.");
        return true;
      },

      resetToSetup: () => {
        set({
          screen: "setup",
          gameStarted: false,
          endgame: null,
          pausedForQuestion: false,
          pendingPauseAt: null,
          pendingQuestion: null,
          draws: [],
          clockRunning: false,
          clockStartedAt: null,
          endModalOpen: false,
          selectedDefId: null,
          busy: null,
          pickMode: null,
          mapPreview: null,
        });
      },

      setRole: (role) => {
        const s = get();
        // Play and Try are two-device modes: each device stays on its chosen side.
        const mode = s.config?.playMode ?? "sandbox";
        if (mode === "play" || mode === "try") return;
        set({ role, pickMode: null });
      },
      setAutoAnswer: (v) => {
        const playMode = get().config?.playMode ?? "sandbox";
        if (playMode === "play") return set({ autoAnswer: false });
        if (playMode === "try") return set({ autoAnswer: true });
        set({ autoAnswer: v });
      },
      setPickMode: (m) => set({ pickMode: m }),
      selectCategory: (cat) => set({ selectedCategory: cat, selectedDefId: null }),
      selectDef: (id) => set({ selectedDefId: id, mapPreview: null }),
      setCustomDistance: (v) => set({ customDistance: v }),
      setMapPreview: (p) => set({ mapPreview: p }),

      setSeeker: (p) => set({ seeker: { lat: p.lat, lng: p.lng } }),

      addTravelMinutes: (minutes) => {
        const s = get();
        if (!s.config || (s.config.playMode ?? "sandbox") !== "try") return;
        const min = Number(minutes);
        if (!Number.isFinite(min) || min <= 0) return;
        // Adding to elapsedSec leaves any currently running clock interval intact.
        set({ elapsedSec: s.elapsedSec + Math.round(min * 60) });
        get().pushToast("info", `+${Math.round(min)} min travel time`, "Real travel time was added to the round clock (Try mode).");
      },

      setHider: (p, opts) => {
        const s = get();
        if (!s.board || !s.config) return false;
        if (s.phase === "endgame") return false; // hideout is locked once endgame starts
        if (s.phase === "seeking" && s.gameStarted) {
          // Once the hider has pressed “Start the game”, only a Move card can relocate them.
          get().pushToast("error", "Hideout locked", "Play a Move card to relocate to another station.");
          return false;
        }
        const mask = decodeMask(s.board.mask);
        // Normal play: the hideout must be one of the remaining possible stations.
        // During Move: any station except the one being left (if there is another).
        let pool: TransitStation[];
        if (s.phase === "moving") {
          const others = s.board.stations.filter((st) => st.id !== s.moveFromStationId);
          pool = others.length ? others : s.board.stations;
        } else if (s.phase === "ended") {
          pool = s.board.stations;
        } else {
          pool = s.board.stations.filter((_st, i) => mask[i] === 1);
        }
        if (!pool.length) {
          get().pushToast("error", "No stations available");
          return false;
        }
        // Clicking an explicit station dot always selects that station.
        if (opts?.stationId) {
          const chosen = pool.find((st) => st.id === opts.stationId);
          if (chosen) {
            set({ hider: { lat: chosen.lat, lng: chosen.lng } });
            return true;
          }
        }
        // Stay in the current station's hiding zone while the requested spot is still inside
        // it — moving into an overlapping neighbour zone does not make the hideout jump.
        if (s.phase === "seeking") {
          const current = currentStationOf(s);
          const zoneRadiusM = SIZE_META[s.config.size].zoneRadiusM;
          if (current && pool.some((st) => st.id === current.id) && haversineMeters(p, current) <= zoneRadiusM + 1e-6) {
            set({ hider: { lat: current.lat, lng: current.lng } });
            return true;
          }
        }
        const nearest = nearestStationTo(pool, p);
        if (!nearest) return false;
        set({ hider: { lat: nearest.lat, lng: nearest.lng } });
        return true;
      },

      toggleStationRuledOut: (stationId) => {
        const s = get();
        if (!s.board || s.role !== "seeker" || s.phase !== "seeking") return;
        const idx = s.board.stations.findIndex((st) => st.id === stationId);
        if (idx < 0) return;
        const st = s.board.stations[idx];
        const mask = decodeMask(s.board.mask);
        const manual = new Set(s.board.manualRuledOut ?? []);
        const auto = new Set(s.board.autoRuledOut ?? []);
        let remaining = s.board.remaining;
        if (manual.has(stationId)) {
          manual.delete(stationId);
          // A station eliminated by a question stays ruled out — only the manual zone
          // exclusion is undone.
          if (!auto.has(stationId) && mask[idx] === 0) {
            mask[idx] = 1;
            remaining += 1;
          }
          get().pushToast(
            "info",
            auto.has(stationId) ? "Zone restored" : "Station restored",
            auto.has(stationId)
              ? `${st.name} is still ruled out by an answer, but its hiding zone is no longer manually ruled out.`
              : `${st.name} and its hiding zone are possible again.`,
          );
        } else {
          manual.add(stationId);
          if (mask[idx] === 1) {
            mask[idx] = 0;
            remaining -= 1;
          }
          get().pushToast(
            "info",
            "Station ruled out",
            `${st.name} will not be the hideout, and its hiding zone is ruled out on the map.`,
          );
        }
        set({
          board: {
            ...s.board,
            mask: encodeMask(mask),
            remaining,
            manualRuledOut: [...manual],
            autoRuledOut: [...auto],
          },
        });
      },

      enterEndgame: () => {
        const s = get();
        if (!s.config || !s.board || s.phase !== "seeking") return false;
        if (!s.gameStarted) {
          get().pushToast("error", "Game hasn't started", "Wait for the hider to press “Start the game”.");
          return false;
        }
        const zoneRadiusM = SIZE_META[s.config.size].zoneRadiusM;
        // The seekers must actually be inside the hider's hiding zone (exact seeker coords,
        // not the nearest station or a snapped point).
        if (haversineMeters(s.seeker, s.hider) > zoneRadiusM + 1e-6) {
          get().pushToast(
            "error",
            "Not in the endgame zone",
            `Get within ${formatDistanceMeters(zoneRadiusM, s.config.units, 0)} of the hider's hiding zone before starting the endgame.`,
          );
          return false;
        }
        const total = s.board.total;
        const cells = new Uint8Array(total).fill(1);
        const droppedDrawCards = s.draws.flatMap((d) => d.cards);
        const station = currentStationOf(s);
        const resumeFromQuestion = s.pausedForQuestion;
        set({
          phase: "endgame",
          pausedForQuestion: false,
          pendingPauseAt: null,
          ...(resumeFromQuestion ? { clockRunning: true, clockStartedAt: Date.now() } : {}),
          endgame: {
            startedAtSec: Math.floor(getElapsedSec(s)),
            zoneCenter: { lat: s.hider.lat, lng: s.hider.lng },
            zoneRadiusM,
            stationId: station?.id ?? null,
            seekerAtEntry: { lat: s.seeker.lat, lng: s.seeker.lng },
          },
          // Clear every question and its effects; keep the hider's hand/time bonuses and clock.
          board: {
            ...s.board,
            mask: encodeMask(cells),
            areaOps: [],
            manualRuledOut: [],
            autoRuledOut: [],
            remaining: total,
          },
          history: [],
          pendingQuestion: null,
          draws: [],
          discard: [...s.discard, ...droppedDrawCards],
          expertAsked: {},
          lastQuestionAt: null,
          selectedDefId: null,
          selectedCategory: null,
          mapPreview: null,
          pickMode: null,
          busy: null,
        });
        get().pushToast("success", "Endgame!", "All questions are cleared. The map now shows only the hiding zone.");
        return true;
      },

      askQuestion: (pq) => {
        const s = get();
        const playMode = s.config?.playMode ?? "sandbox";
        const runningNow = s.clockRunning && s.phase === "seeking";
        // Try pauses immediately while the hider confirms/vetoes/rerolls.
        const autoPause = playMode === "try" && runningNow;
        const pausedSec = autoPause ? Math.floor(getElapsedSec(s)) : s.elapsedSec;
        // Play keeps the clock running for the answer window (10/10/20 min) and only pauses
        // if the question is still unanswered when that window expires.
        const pendingPauseAt = playMode === "play" && runningNow && s.config ? Date.now() + ANSWER_WINDOW_MIN[s.config.size] * 60_000 : null;
        set({
          pendingQuestion: pq,
          pendingPauseAt,
          selectedDefId: null,
          mapPreview: null,
          pickMode: null,
          ...(autoPause ? { elapsedSec: pausedSec, clockRunning: false, clockStartedAt: null, pausedForQuestion: true } : {}),
        });
      },

      checkAnswerWindow: () => {
        const s = get();
        if (!s.pendingQuestion || s.phase !== "seeking" || s.pendingPauseAt === null) return false;
        if (!s.clockRunning || s.clockStartedAt === null) return false;
        if (Date.now() < s.pendingPauseAt) return false;
        // Freeze the clock at the deadline, not at whenever the interval happened to tick.
        const elapsed = s.elapsedSec + Math.max(0, (s.pendingPauseAt - s.clockStartedAt) / 1000);
        set({
          elapsedSec: Math.floor(elapsed),
          clockRunning: false,
          clockStartedAt: null,
          pausedForQuestion: true,
        });
        return true;
      },

      answerPending: async (override) => {
        if (resolving) return false;
        const s = get();
        const pq = s.pendingQuestion;
        const board = s.board;
        const cfg = s.config;
        if (!pq || !board || !cfg) return false;
        if (s.draws.length > 0) {
          get().pushToast("error", "Finish the reward draw first");
          return false;
        }
        resolving = true;
        set({
          busy:
            pq.kind === "weather"
              ? "Reading the weather across the board…"
              : pq.kind === "admin-match"
                ? "Looking up administrative boundaries…"
                : pq.kind.startsWith("poi") ||
                    pq.kind === "tentacle" ||
                    pq.kind === "transit-line" ||
                    pq.kind === "landmass" ||
                    pq.kind === "water-match" ||
                    pq.kind === "water-measure" ||
                    pq.kind === "metro-tentacle"
                  ? "Checking the map data…"
                  : pq.kind === "elevation-measure"
                    ? "Looking up elevations…"
                    : pq.kind === "admin-border"
                      ? "Checking administrative borders…"
                      : "Checking the hider's spot…",
        });
        try {
          const computed: AnswerComputation = await computeAnswer(
            pq,
            {
              bounds: board.bounds,
              hider: get().hider,
              units: cfg.units,
              mode: cfg.mode,
              size: cfg.size,
              stations: board.stations,
            },
            override,
          );
          const cur = get();
          if (!cur.pendingQuestion || cur.pendingQuestion.id !== pq.id) return false;
          const curBoard = cur.board!;
          const maskBytes = decodeMask(curBoard.mask);
          const hIdx = stationIndexForPoint(curBoard.stations, cur.hider);
          const hWasAlive = hIdx >= 0 && maskBytes[hIdx] === 1;
          const autoRuledOut = new Set(curBoard.autoRuledOut ?? []);
          let eliminated = 0;
          for (let i = 0; i < curBoard.stations.length; i++) {
            if (!computed.keep(curBoard.stations[i].lat, curBoard.stations[i].lng, i)) {
              autoRuledOut.add(curBoard.stations[i].id);
              if (maskBytes[i]) {
                maskBytes[i] = 0;
                eliminated++;
              }
            }
          }
          // The hider's actual station can never be eliminated by a truthful answer.
          if (hWasAlive && maskBytes[hIdx] === 0) {
            maskBytes[hIdx] = 1;
            eliminated--;
            autoRuledOut.delete(curBoard.stations[hIdx].id);
          }
          const remaining = curBoard.remaining - eliminated;
          const areaOps = computed.areaOps?.length ? [...(curBoard.areaOps ?? []), ...computed.areaOps] : curBoard.areaOps;

          const active = cur.activeCurses.map((c) => ({ ...c }));
          const flags = { ...cur.flags };
          const onlyTime = active.some((c) => c.special === "sandman");
          const unlimited = active.some((c) => c.special === "pocketwatch");
          const reward = rewardFor(pq, cfg.mode, computed);
          const instances = cfg.mode === "expert" ? 1 : Math.max(1, pq.repeatCount + 1);
          let deck = [...cur.deck];
          let discard = [...cur.discard];
          const draws = [...cur.draws];
          let totalDrawn = 0;
          let nominalKeep = 0;
          let freeQuestionUsed = false;

          if (flags.freeNextQuestion) {
            flags.freeNextQuestion = false;
            freeQuestionUsed = true;
          } else {
            for (let k = 0; k < instances; k++) {
              let extra = 0;
              const ovIdx = active.findIndex((c) => c.special === "overflowing-chalice" && (c.charges ?? 0) > 0);
              if (ovIdx >= 0) {
                extra = 1;
                active[ovIdx] = { ...active[ovIdx], charges: (active[ovIdx].charges ?? 1) - 1 };
                if ((active[ovIdx].charges ?? 0) <= 0) active.splice(ovIdx, 1);
              }
              const n = reward.draw + extra;
              if (n <= 0) continue;
              const res = drawFrom(deck, discard, n, onlyTime ? ["time"] : undefined);
              deck = res.deck;
              discard = res.discard;
              totalDrawn += res.drawn.length;
              nominalKeep += Math.min(reward.keep, res.drawn.length);
              if (res.drawn.length > 0) {
                draws.push({
                  id: uid("draw"),
                  cards: res.drawn,
                  keep: reward.keep,
                  allowedKeepKinds: onlyTime ? ["time"] : undefined,
                  allowUnlimitedTimeBonuses: unlimited,
                  source: `${pq.icon} ${pq.label}`,
                  rewardIndex: k + 1,
                  rewardTotal: instances,
                });
              }
            }
          }

          const expertAsked = { ...cur.expertAsked };
          if (cfg.mode === "expert") {
            const catDefs = getDefsFor("expert", cfg.size, pq.category).map((d) => d.id);
            let list = [...(expertAsked[pq.category] ?? [])];
            const complete = catDefs.length > 0 && catDefs.every((id) => list.includes(id));
            if (complete) list = [];
            if (!list.includes(pq.defId)) list.push(pq.defId);
            expertAsked[pq.category] = list;
          }

          let nextActive = active;
          if (active.some((c) => c.special === "spotty-memory")) {
            const cats = categoriesFor(cfg.mode, cfg.size);
            const choices = cats.filter((c) => c !== pq.category);
            const pick = choices.length ? choices[Math.floor(Math.random() * choices.length)] : cats[0];
            nextActive = active.map((c) =>
              c.special === "spotty-memory"
                ? { ...c, category: pick, text: `Disabled category: ${CATEGORY_META[pick].label}. Rerolls after every answered question.` }
                : c,
            );
          }

          const curPlayMode = cfg.playMode ?? "sandbox";
          // Play mode: if the answer arrives after the answer window expired but before the
          // interval ticked (e.g. phones were off), freeze the clock at the deadline first.
          const deadlinePassed =
            curPlayMode === "play" &&
            cur.pendingQuestion !== null &&
            cur.pendingPauseAt !== null &&
            cur.clockRunning &&
            cur.clockStartedAt !== null &&
            Date.now() >= cur.pendingPauseAt;
          const frozenAtDeadline = deadlinePassed
            ? Math.floor(cur.elapsedSec + Math.max(0, (cur.pendingPauseAt! - cur.clockStartedAt!) / 1000))
            : cur.elapsedSec;
          const resumeFromQuestion = (cur.pausedForQuestion || deadlinePassed) && (cur.phase === "seeking" || cur.phase === "endgame");
          const tryPenaltyMin = curPlayMode === "try" ? TRY_ANSWER_PENALTY_MIN[cfg.size] : 0;
          const nextElapsed = frozenAtDeadline + tryPenaltyMin * 60;
          const detailParts = [computed.detail, computed.dataNote].filter(Boolean);
          if (freeQuestionUsed) detailParts.push("Curse of the Impressionable Consumer: this question was free.");
          if (tryPenaltyMin > 0) detailParts.push(`Try mode auto-answer: +${tryPenaltyMin} min added to the round clock.`);
          const record: QuestionRecord = {
            id: uid("rec"),
            category: pq.category,
            kind: pq.kind,
            icon: pq.icon,
            prompt: pq.prompt,
            shortLabel: pq.label,
            askKey: pq.askKey,
            status: "answered",
            answer: computed.answer,
            answerLabel: computed.label,
            detail: detailParts.join(" "),
            eliminated,
            remainingBefore: curBoard.remaining,
            remainingAfter: remaining,
            reward: totalDrawn > 0 || nominalKeep > 0 ? { draw: totalDrawn, keep: nominalKeep } : null,
            atSec: Math.floor(getElapsedSec(cur)),
          };

          set({
            board: {
              ...curBoard,
              mask: encodeMask(maskBytes),
              areaOps,
              remaining,
              manualRuledOut: curBoard.manualRuledOut ?? [],
              autoRuledOut: [...autoRuledOut],
            },
            pendingQuestion: null,
            pausedForQuestion: false,
            pendingPauseAt: null,
            draws,
            deck,
            discard,
            activeCurses: nextActive,
            flags,
            expertAsked,
            lastQuestionAt: { ...pq.at },
            history: [...cur.history, record],
            selectedDefId: null,
            busy: null,
            mapPreview: null,
            ...(resumeFromQuestion
              ? { elapsedSec: nextElapsed, clockRunning: true, clockStartedAt: Date.now() }
              : tryPenaltyMin > 0
                ? { elapsedSec: nextElapsed }
                : {}),
            // Only Sandbox auto-switches devices to the hider to manage the draw; Play and
            // Try are two-device modes where the hider's own device picks the cards.
            ...(draws.length > 0 && cur.autoAnswer && (cfg.playMode ?? "sandbox") === "sandbox" ? { role: "hider" as Role } : {}),
          });
          return true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Could not answer that question.";
          set({ busy: null });
          get().pushToast("error", "Couldn't auto-answer", msg);
          return false;
        } finally {
          resolving = false;
        }
      },

      vetoPending: () => {
        const s = get();
        const pq = s.pendingQuestion;
        if (!pq || resolving) return false;
        // Veto always requires and spends a Veto card in hand.
        const card = s.hand.find((c) => getCard(c.defId).power === "veto");
        if (!card) {
          get().pushToast("error", "No Veto in hand", "Veto can only be played if you hold a Veto card.");
          return false;
        }
        const playMode = s.config?.playMode ?? "sandbox";
        const penaltyMin = playMode === "play" || playMode === "try" ? VETO_RANDOMIZE_PENALTY_MIN : 0;
        const penaltySec = penaltyMin * 60;
        const now = Date.now();
        const record: QuestionRecord = {
          id: uid("rec"),
          category: pq.category,
          kind: pq.kind,
          icon: pq.icon,
          prompt: pq.prompt,
          shortLabel: pq.label,
          askKey: pq.askKey,
          status: "vetoed",
          answer: "vetoed",
          answerLabel: "Vetoed",
          detail:
            `The hider played a Veto.${penaltyMin > 0 ? ` +${penaltyMin} min added to the clock.` : ""} No answer, no cards, no chopping.` +
            (s.config?.mode === "expert" ? " In Expert Mode a vetoed question doesn't count toward the category cycle." : " The question still counts as asked."),
          eliminated: 0,
          remainingBefore: s.board?.remaining,
          remainingAfter: s.board?.remaining,
          reward: null,
          atSec: Math.floor(getElapsedSec(s)),
        };
        // Play: if the answer window just ran out, resume from there (counting only up to
        // the deadline, not any idle gap). Try: resume from the pending-answer pause.
        const deadlinePassed =
          playMode === "play" && s.pendingPauseAt !== null && s.clockRunning && s.clockStartedAt !== null && now >= s.pendingPauseAt;
        const frozenAtDeadline = deadlinePassed
          ? Math.floor(s.elapsedSec + Math.max(0, (s.pendingPauseAt! - s.clockStartedAt!) / 1000))
          : s.elapsedSec;
        const resumeFromQuestion = (s.pausedForQuestion || deadlinePassed) && (s.phase === "seeking" || s.phase === "endgame");
        const baseElapsed = resumeFromQuestion ? frozenAtDeadline : s.elapsedSec;
        const nextElapsed = baseElapsed + penaltySec;
        set({
          hand: s.hand.filter((c) => c.uid !== card.uid),
          discard: [...s.discard, card.defId],
          pendingQuestion: null,
          pausedForQuestion: false,
          pendingPauseAt: null,
          lastQuestionAt: { ...pq.at },
          history: [...s.history, record],
          busy: null,
          mapPreview: null,
          ...(resumeFromQuestion
            ? { elapsedSec: nextElapsed, clockRunning: true, clockStartedAt: now }
            : penaltySec > 0
              ? { elapsedSec: nextElapsed }
              : {}),
        });
        get().pushToast(
          "info",
          "Question vetoed",
          penaltyMin > 0
            ? `Veto card spent — no answer, no cards. +${penaltyMin} min added to the clock.`
            : "No answer, no cards — the hider burned a Veto.",
        );
        return true;
      },

      randomizePending: () => {
        const s = get();
        const pq = s.pendingQuestion;
        const cfg = s.config;
        if (!pq || !cfg || resolving) return false;
        // Randomize always requires and spends a Randomize card in hand.
        const card = s.hand.find((c) => getCard(c.defId).power === "randomize");
        if (!card) {
          get().pushToast("error", "No Randomize in hand", "Randomize can only be played if you hold a Randomize card.");
          return false;
        }
        const catDefs = getDefsFor(cfg.mode, cfg.size, pq.category).filter((d) => d.id !== pq.defId && !d.custom);
        const askKeyMap = new Map(catDefs.map((d) => [d.id, askKeyFor(d, cfg.units)]));
        const answeredKeys = new Set(
          s.history.filter((h) => (h.status === "answered" || h.status === "vetoed") && h.askKey).map((h) => h.askKey!),
        );
        const expertSet = cfg.mode === "expert" ? expertAskedInCycle(s, pq.category) : new Set<string>();
        const travelOK = (d: (typeof catDefs)[number]) => {
          if (d.kind !== "thermometer" || !pq.from) return true;
          const distVal = distanceForDef(d, cfg.units);
          if (!distVal) return true;
          return haversineMeters(pq.at, pq.from) >= distVal.meters - 1;
        };
        const valid = catDefs.filter(travelOK);
        const unasked = valid.filter((d) => {
          if (cfg.mode === "expert") return !expertSet.has(d.id);
          const key = askKeyMap.get(d.id) ?? d.id;
          return !answeredKeys.has(key);
        });
        const pool = unasked.length ? unasked : [];
        if (!pool.length) {
          get().pushToast("error", "Nothing to randomize into", `There are no unasked ${CATEGORY_META[pq.category].label} questions left that fit this spot.`);
          return false;
        }
        const def = pool[Math.floor(Math.random() * pool.length)];
        const replacement = pendingFromReplacement(pq, def, {
          config: cfg,
          seeker: s.seeker,
          lastQuestionAt: s.lastQuestionAt,
          history: s.history,
          expertAsked: s.expertAsked,
        });
        const playMode = cfg.playMode ?? "sandbox";
        const isPlay = playMode === "play";
        const penaltyMin = isPlay || playMode === "try" ? VETO_RANDOMIZE_PENALTY_MIN : 0;
        const penaltySec = penaltyMin * 60;
        const now = Date.now();
        const record: QuestionRecord = {
          id: uid("rec"),
          category: pq.category,
          kind: pq.kind,
          icon: "🔀",
          prompt: pq.prompt,
          shortLabel: pq.label,
          askKey: pq.askKey,
          status: "randomized",
          answer: "randomized",
          answerLabel: "Randomized",
          detail: `The hider played Randomize.${penaltyMin > 0 ? ` +${penaltyMin} min added to the clock.` : ""} New question: ${replacement.prompt}`,
          eliminated: 0,
          remainingBefore: s.board?.remaining,
          remainingAfter: s.board?.remaining,
          reward: null,
          atSec: Math.floor(getElapsedSec(s)),
        };
        // Play: if the answer window had run out, resume the clock (counting only to the
        // deadline) and start a fresh 10/10/20 window for the replacement question.
        const deadlinePassed =
          isPlay && s.pendingPauseAt !== null && s.clockRunning && s.clockStartedAt !== null && now >= s.pendingPauseAt;
        const frozenAtDeadline = deadlinePassed
          ? Math.floor(s.elapsedSec + Math.max(0, (s.pendingPauseAt! - s.clockStartedAt!) / 1000))
          : s.elapsedSec;
        const resumeFromDeadline = isPlay && (s.pausedForQuestion || deadlinePassed);
        const baseElapsed = resumeFromDeadline ? frozenAtDeadline : s.elapsedSec;
        const nextElapsed = baseElapsed + penaltySec;
        const nowClockRunning = resumeFromDeadline ? true : s.clockRunning;
        const pendingPauseAt = isPlay && nowClockRunning ? now + ANSWER_WINDOW_MIN[cfg.size] * 60_000 : null;
        set({
          hand: s.hand.filter((c) => c.uid !== card.uid),
          discard: [...s.discard, card.defId],
          pendingQuestion: replacement,
          pendingPauseAt,
          // Try stays paused for the replacement; Play gets a fresh 10/10/20 answer window.
          pausedForQuestion: isPlay ? false : s.pausedForQuestion,
          ...(resumeFromDeadline
            ? { elapsedSec: nextElapsed, clockRunning: true, clockStartedAt: now }
            : penaltySec > 0
              ? { elapsedSec: nextElapsed }
              : {}),
          history: [...s.history, record],
          busy: null,
          mapPreview: null,
        });
        get().pushToast("info", "Randomized!", penaltyMin > 0 ? `+${penaltyMin} min added to the clock · ${replacement.prompt}` : replacement.prompt);
        return true;
      },

      keepDraw: (drawId, selected) => {
        const s = get();
        const draw = s.draws[0];
        if (!draw || draw.id !== drawId) return false;
        const uniq = [...new Set(selected)].filter((i) => i >= 0 && i < draw.cards.length).sort((a, b) => a - b);
        const capacity = handLimitOf(s) - s.hand.length;
        if (uniq.length > capacity) {
          get().pushToast("error", "Hand is full", `Discard ${uniq.length - Math.max(0, capacity)} card${uniq.length - Math.max(0, capacity) > 1 ? "s" : ""} from your hand first.`);
          return false;
        }
        const defs = draw.cards.map(getCard);
        const required = Math.min(draw.keep, draw.cards.length);
        if (draw.allowUnlimitedTimeBonuses) {
          const timeCount = uniq.filter((i) => defs[i].kind === "time").length;
          const otherCount = uniq.length - timeCount;
          const used = (timeCount > 0 ? 1 : 0) + otherCount;
          // Keeping zero cards is always allowed; keeping more only if they fit the keep slots.
          if (used > draw.keep) {
            get().pushToast("error", "Too many cards kept", `Pocketwatch lets any number of time bonuses count as 1 card kept. With ${draw.keep} keep slot${draw.keep > 1 ? "s" : ""}, select time bonuses plus at most ${Math.max(0, draw.keep - 1)} other card${draw.keep - 1 === 1 ? "" : "s"}.`);
            return false;
          }
        } else if (uniq.length > required) {
          get().pushToast("error", "Too many cards kept", `You may keep up to ${required} of the ${draw.cards.length} drawn cards — or none at all.`);
          return false;
        }
        const picked = new Set(uniq);
        const kept = draw.cards.filter((_, i) => picked.has(i));
        const rest = draw.cards.filter((_, i) => !picked.has(i));
        const draws = s.draws.slice(1);
        set({
          hand: [...s.hand, ...kept.map((defId) => ({ uid: uid("c"), defId }))],
          draws,
          discard: [...s.discard, ...rest],
          // Only Sandbox auto-answers hop back to the seeker view after a draw. Play and Try
          // have fixed device roles: the hider must stay in the hider panel after picking cards.
          ...(draws.length === 0 && s.autoAnswer && (s.config?.playMode ?? "sandbox") === "sandbox" ? { role: "seeker" as Role } : {}),
        });
        return true;
      },

      discardHandCard: (cardUid) => {
        const s = get();
        const card = s.hand.find((c) => c.uid === cardUid);
        if (!card) return;
        set({
          hand: s.hand.filter((c) => c.uid !== cardUid),
          discard: [...s.discard, card.defId],
        });
      },

      playExpand: (cardUid) => {
        const s = get();
        const card = s.hand.find((c) => c.uid === cardUid);
        const def = card ? getCard(card.defId) : null;
        if (!card || !def || def.power !== "expand") return false;
        const onlyTime = s.activeCurses.some((c) => c.special === "sandman");
        const res = drawFrom(s.deck, s.discard, 1, onlyTime ? ["time"] : undefined);
        const hand = [...s.hand.filter((c) => c.uid !== cardUid), ...res.drawn.map((defId) => ({ uid: uid("c"), defId }))];
        set({
          hand,
          deck: res.deck,
          discard: [...res.discard, card.defId],
          flags: { ...s.flags, handLimitDelta: s.flags.handLimitDelta + 1 },
        });
        get().pushToast("success", "Hand expanded", `Drew ${res.drawn.length ? getCard(res.drawn[0]).title : "no card"} and raised your hand limit to ${handLimitOf(get())}.`);
        return true;
      },

      playDiscardDraw: (cardUid, discardUids) => {
        const s = get();
        const card = s.hand.find((c) => c.uid === cardUid);
        const def = card ? getCard(card.defId) : null;
        if (!card || !def || def.power !== "discard-draw" || !def.powerDraw) return false;
        const uniq = [...new Set(discardUids)].filter((u) => u !== cardUid);
        if (uniq.length !== def.powerDraw.discard) {
          get().pushToast("error", "Pick the right number of cards to discard");
          return false;
        }
        const costCards = uniq.map((u) => s.hand.find((c) => c.uid === u)).filter(Boolean) as HandCard[];
        if (costCards.length !== def.powerDraw.discard) {
          get().pushToast("error", "Those cards aren't in your hand");
          return false;
        }
        const onlyTime = s.activeCurses.some((c) => c.special === "sandman");
        const res = drawFrom(s.deck, s.discard, def.powerDraw.draw, onlyTime ? ["time"] : undefined);
        const costSet = new Set(uniq);
        const hand = [...s.hand.filter((c) => c.uid !== cardUid && !costSet.has(c.uid)), ...res.drawn.map((defId) => ({ uid: uid("c"), defId }))];
        set({
          hand,
          deck: res.deck,
          discard: [...res.discard, def.id, ...costCards.map((c) => c.defId)],
        });
        get().pushToast("success", `${def.title} played`, `Drew ${res.drawn.length} new card${res.drawn.length === 1 ? "" : "s"}.`);
        return true;
      },

      playDuplicate: (cardUid, targetUid) => {
        const s = get();
        const dup = s.hand.find((c) => c.uid === cardUid);
        const target = s.hand.find((c) => c.uid === targetUid);
        if (!dup || !target || dup.uid === target.uid) return false;
        if (getCard(dup.defId).power !== "duplicate") return false;
        const targetDef = getCard(target.defId);
        if (targetDef.power === "duplicate") {
          get().pushToast("error", "Pick another card", "Duplicate can't copy another Duplicate.");
          return false;
        }
        set({
          hand: s.hand.map((c) => (c.uid === cardUid ? { ...c, defId: target.defId, isCopy: true } : c)),
        });
        get().pushToast("success", "Duplicate played", `Your Duplicate is now ${targetDef.title}.`);
        return true;
      },

      playMove: (cardUid) => {
        const s = get();
        if (!s.config) return false;
        if (s.phase !== "seeking") {
          get().pushToast("error", "Can't play Move right now");
          return false;
        }
        if (!s.gameStarted) {
          get().pushToast("error", "Start the game first", "Press “Start the game” in the hider panel before playing Move.");
          return false;
        }
        if (s.pendingQuestion) {
          get().pushToast("error", "Answer the open question first", "Move can be played once the pending question is resolved.");
          return false;
        }
        if (s.draws.length > 0) {
          get().pushToast("error", "Finish the reward draw first");
          return false;
        }
        const card = s.hand.find((c) => c.uid === cardUid);
        const def = card ? getCard(card.defId) : null;
        if (!card || !def || def.power !== "move") return false;
        const pausedAt = Math.floor(getElapsedSec(s));
        const moveVals = def.values?.[0];
        const moveMinutes = Array.isArray(moveVals) ? moveVals[{ small: 0, medium: 1, large: 2 }[s.config.size]] : 10;
        const fromStation = currentStationOf(s);
        const fromStationId = fromStation?.id ?? null;
        const record: QuestionRecord = {
          id: uid("rec"),
          category: "system",
          kind: "system",
          icon: "🚚",
          prompt: "Move — the hider is relocating",
          shortLabel: "Move",
          status: "move",
          answerLabel: "Relocating",
          detail: `The hider played Move, discarded their hand and paused the clock. Move mode gives ${moveMinutes} minutes in real Hide + Seek. Pick a different station inside the board, then confirm to reset the board and resume.`,
          eliminated: 0,
          atSec: pausedAt,
        };
        set({
          hand: [],
          discard: [...s.discard, ...s.hand.map((c) => c.defId)],
          pendingQuestion: null,
          draws: [],
          elapsedSec: pausedAt,
          clockRunning: false,
          clockStartedAt: null,
          phase: "moving",
          role: "hider",
          moveFromStationId: fromStationId,
          selectedDefId: null,
          mapPreview: null,
          pickMode: "hider",
          history: [...s.history, record],
        });
        get().pushToast("info", "Move played", "Clock paused. Click a different station on the map, then confirm the move.");
        return true;
      },

      confirmMove: () => {
        const s = get();
        if (s.phase !== "moving" || !s.board || !s.config) return;
        const current = currentStationOf(s);
        if (s.board.stations.length > 1 && s.moveFromStationId && current?.id === s.moveFromStationId) {
          get().pushToast("error", "Pick a different station", "Click another transit station on the map (or use the Pick button) before confirming your Move.");
          return;
        }
        const total = s.board.total;
        const cells = new Uint8Array(total).fill(1);
        const record: QuestionRecord = {
          id: uid("rec"),
          category: "system",
          kind: "system",
          icon: "🗺️",
          prompt: "New hideout set — board reset",
          shortLabel: "Move complete",
          status: "info",
          answerLabel: "Board 100%",
          detail: "All old board chops were cleared and the new station is set. The seekers' clock has resumed.",
          eliminated: 0,
          remainingBefore: s.board.remaining,
          remainingAfter: total,
          atSec: s.elapsedSec,
        };
        set({
          board: { ...s.board, mask: encodeMask(cells), areaOps: [], manualRuledOut: [], autoRuledOut: [], remaining: total },
          phase: "seeking",
          gameStarted: true,
          moveFromStationId: null,
          pausedForQuestion: false,
          pendingPauseAt: null,
          clockRunning: true,
          clockStartedAt: Date.now(),
          lastQuestionAt: null,
          pendingQuestion: null,
          selectedDefId: null,
          pickMode: null,
          history: [...s.history, record],
        });
        get().pushToast("success", "Move complete", "The board reset to 100%. The round clock is running again.");
      },

      castCurse: (cardUid, opts) => {
        const s = get();
        const cfg = s.config;
        if (!cfg) return fail("No game in progress.");
        if (s.phase !== "seeking") return fail("Curses can only be cast during the seeking phase.");
        const card = s.hand.find((c) => c.uid === cardUid);
        if (!card) return fail("That card isn't in your hand.");
        const def = getCard(card.defId);
        const info = def.curse;
        if (def.kind !== "curse" || !info || !def.cost) return fail("That isn't a curse card.");
        const sizeIdx = { small: 0, medium: 1, large: 2 }[cfg.size];
        const size = cfg.size;

        if (info.block !== "none") {
          const blocking = blockingCurseOf(s);
          if (blocking) return fail(`“${blocking.title}” is already blocking the seekers. Finish it before casting another blocking curse.`);
        }

        const others = s.hand.filter((c) => c.uid !== cardUid);
        let costUids: string[] = [];
        const uniqueOpts = [...new Set(opts.costCards ?? [])].filter((u) => u !== cardUid);
        const selectedCards = uniqueOpts.map((u) => others.find((c) => c.uid === u));
        if (selectedCards.some((c) => !c)) return fail("Some of the selected cost cards aren't in your hand.");

        let banCategory: Category | undefined;
        let nextDelta = s.flags.handLimitDelta;

        switch (def.cost.kind) {
          case "none":
          case "manual":
            break;
          case "free-question":
            break;
          case "roll":
            break;
          case "discard": {
            if (uniqueOpts.length !== def.cost.n) return fail(`Select exactly ${def.cost.n} other card${def.cost.n > 1 ? "s" : ""} to discard.`);
            costUids = uniqueOpts;
            break;
          }
          case "discard-hand":
            costUids = others.map((c) => c.uid);
            break;
          case "discard-kind": {
            if (uniqueOpts.length !== 1) return fail(`Select one ${def.cost.cardKind === "time" ? "time bonus" : "power-up"} to discard.`);
            const target = others.find((c) => c.uid === uniqueOpts[0]);
            if (!target || getCard(target.defId).kind !== def.cost.cardKind) {
              return fail(`That card isn't a ${def.cost.cardKind === "time" ? "time bonus" : "power-up"}.`);
            }
            costUids = uniqueOpts;
            break;
          }
          case "discard-non-time":
            costUids = others.filter((c) => getCard(c.defId).kind !== "time").map((c) => c.uid);
            break;
          case "reduce-hand": {
            nextDelta = s.flags.handLimitDelta - def.cost.by;
            if (HAND_LIMIT + nextDelta < 1) return fail("Your hand limit can't drop below 1.");
            break;
          }
        }

        // Extra requirements for specific curses
        if (info.special === "drained-brain") {
          if (!opts.banCategory) return fail("Choose a question category to ban.");
          if (!categoriesFor(cfg.mode, cfg.size).includes(opts.banCategory)) return fail("That category isn't in this game.");
          if (s.pendingQuestion && s.pendingQuestion.category === opts.banCategory) {
            return fail("You can't ban the category of the question that's waiting for an answer.");
          }
          banCategory = opts.banCategory;
        }

        const costCards = others.filter((c) => costUids.includes(c.uid));
        let rolled: number | undefined;
        let safe: boolean | undefined;
        if (def.cost.kind === "roll") {
          rolled = 1 + Math.floor(Math.random() * 6);
          safe = def.cost.safe === "even" ? rolled % 2 === 0 : rolled >= 5;
        }

        const discardBase = [...s.discard, def.id, ...costCards.map((c) => c.defId)];
        let hand = others.filter((c) => !costUids.includes(c.uid));

        if (safe) {
          set({ hand, discard: discardBase });
          get().pushToast("dice", `Rolled a ${rolled}`, `${def.title} fizzles — no effect. The card is discarded.`);
          return { ok: true, title: def.title, cast: false, rolled, safe: true };
        }

        let active = [...s.activeCurses];
        let deck = s.deck;
        let flags = { ...s.flags, handLimitDelta: nextDelta };
        const id = uid("curse");
        let toastMsg = "";

        if (info.special === "overflowing-chalice") {
          active.push({
            id,
            defId: def.id,
            title: def.title,
            icon: def.icon,
            text: "Next 3 reward draws: draw 1 extra card (keep the same number).",
            block: "none",
            special: info.special,
            charges: 3,
            clearable: false,
          });
          toastMsg = "The next 3 reward draws each add one extra card to draw.";
        } else if (info.special === "drained-brain") {
          active.push({
            id,
            defId: def.id,
            title: def.title,
            icon: def.icon,
            text: `No ${CATEGORY_META[banCategory!].label} questions for the rest of the round.`,
            block: "none",
            special: info.special,
            category: banCategory,
            clearable: false,
          });
          toastMsg = `${CATEGORY_META[banCategory!].label} questions are banned for the rest of the round.`;
        } else if (info.special === "spotty-memory") {
          const cats = categoriesFor(cfg.mode, cfg.size);
          const choices = cats.filter((c) => c !== s.pendingQuestion?.category);
          const pick = choices.length ? choices[Math.floor(Math.random() * choices.length)] : cats[0];
          active.push({
            id,
            defId: def.id,
            title: def.title,
            icon: def.icon,
            text: `Disabled category: ${CATEGORY_META[pick].label}. Rerolls after every answered question.`,
            block: "none",
            special: info.special,
            category: pick,
            clearable: false,
          });
          toastMsg = `${CATEGORY_META[pick].label} is disabled until the next question is answered, then it rerolls.`;
        } else if (info.special === "sandman") {
          deck = s.deck.filter((c) => getCard(c).kind === "time");
          active.push({
            id,
            defId: def.id,
            title: def.title,
            icon: def.icon,
            text: "Only time bonus cards can be drawn for the rest of the round.",
            block: "none",
            special: info.special,
            clearable: false,
          });
          toastMsg = "Non-time-bonus cards were stripped from the deck. Only time bonuses can be drawn now.";
        } else if (info.special === "pocketwatch") {
          active.push({
            id,
            defId: def.id,
            title: def.title,
            icon: def.icon,
            text: `Hand limit reduced by 1. From any draw you may keep any number of time bonuses — they count as one card kept.`,
            block: "none",
            special: info.special,
            clearable: false,
          });
          toastMsg = `Hand limit is now ${Math.max(1, HAND_LIMIT + nextDelta)}. Time bonuses are unlimited in each draw.`;
        } else if (info.special === "free-question") {
          active.push({
            id,
            defId: def.id,
            title: def.title,
            icon: def.icon,
            text: cardText(def, size) + " When the hider clears this curse, the seekers' next question is free (no cards to the hider).",
            block: info.block,
            special: info.special,
            clearable: true,
          });
          toastMsg = "Clear it once the seekers complete the task. Their next question will then be free.";
        } else {
          const minutes = info.minutes ? info.minutes[sizeIdx] : undefined;
          active.push({
            id,
            defId: def.id,
            title: def.title,
            icon: def.icon,
            text: cardText(def, size),
            block: info.block,
            special: info.special,
            clearable: info.duration !== "rest",
            expiresAtSec: info.duration === "timed" && minutes ? Math.floor(getElapsedSec(s)) + minutes * 60 : undefined,
            bonus: info.bonus
              ? { minutes: info.bonus[sizeIdx], label: info.bonusLabel ?? "Bonus condition met", claimed: false }
              : undefined,
          });
          toastMsg =
            info.block === "questions"
              ? "Questions are blocked until the seekers complete the curse and you clear it."
              : info.block === "transit"
                ? "Transit is blocked until the curse is cleared."
                : info.block === "both"
                  ? "Questions and transit are blocked until the curse is cleared."
                  : info.duration === "timed" && minutes
                    ? `Active for ${minutes} minutes of game clock.`
                    : "Curse is now in effect.";
        }

        set({ hand, discard: discardBase, activeCurses: active, deck, flags });
        get().pushToast("success", `${def.title} cast`, toastMsg);
        return { ok: true, title: def.title, cast: true, rolled, safe };
      },

      clearCurse: (id) => {
        const s = get();
        const curse = s.activeCurses.find((c) => c.id === id);
        if (!curse) return;
        if (!curse.clearable) {
          get().pushToast("info", "That curse stays active", "It lasts for the rest of the round or is removed automatically.");
          return;
        }
        const activeCurses = s.activeCurses.filter((c) => c.id !== id);
        const expired = curse.expiresAtSec !== undefined && curse.expiresAtSec <= getElapsedSec(s);
        if (expired) {
          set({ activeCurses });
          get().pushToast("info", "Curse expired", `${curse.title} ran out of time.`);
          return;
        }
        if (curse.special === "free-question") {
          set({ activeCurses, flags: { ...s.flags, freeNextQuestion: true } });
          get().pushToast("success", "Curse cleared", "The seekers' next question is free — the hider draws no cards for it.");
        } else {
          set({ activeCurses });
          get().pushToast("success", "Curse cleared", `${curse.title} is no longer active.`);
        }
      },

      claimCurseBonus: (id) => {
        const s = get();
        const curse = s.activeCurses.find((c) => c.id === id);
        if (!curse || !curse.bonus || curse.bonus.claimed) return;
        set({
          bonusMinutes: s.bonusMinutes + curse.bonus.minutes,
          activeCurses: s.activeCurses.map((c) => (c.id === id ? { ...c, bonus: { ...c.bonus!, claimed: true } } : c)),
        });
        get().pushToast("success", `+${curse.bonus.minutes} bonus minutes`, `${curse.bonus.label}. Banked straight onto the hider's final time.`);
      },

      endRound: (reason) => {
        const s = get();
        if (!s.config || !s.board || s.phase === "ended") return;
        const score = scoreRound(s);
        const cfg = s.config;
        const result: RoundResult = {
          id: uid("round"),
          roundNumber: get().leaderboard.length + 1,
          mode: cfg.mode,
          size: cfg.size,
          units: cfg.units,
          hiderName: cfg.hiderName || "Hider",
          seekerName: cfg.seekerName || "Seekers",
          placeLabel: cfg.center.label,
          baseSec: score.baseSec,
          curseBonusMin: score.curseBonusMin,
          cardBonusMin: score.cardBonusMin,
          totalSec: score.totalSec,
          reason,
          endedAt: Date.now(),
          hand: s.hand.map((c) => ({ defId: c.defId, isCopy: c.isCopy })),
        };
        const droppedDrawCards = s.draws.flatMap((d) => d.cards);
        set({
          phase: "ended",
          elapsedSec: score.baseSec,
          clockRunning: false,
          clockStartedAt: null,
          pausedForQuestion: false,
          pendingPauseAt: null,
          bonusMinutes: s.bonusMinutes,
          pendingQuestion: null,
          draws: [],
          discard: [...s.discard, ...droppedDrawCards],
          selectedDefId: null,
          mapPreview: null,
          pickMode: null,
          busy: null,
          leaderboard: [...s.leaderboard, result],
          lastResult: result,
          endModalOpen: true,
        });
      },

      pauseClock: () => {
        const s = get();
        if (!s.clockRunning) return;
        const sec = Math.floor(getElapsedSec(s));
        set({ elapsedSec: sec, clockRunning: false, clockStartedAt: null, pausedForQuestion: false, pendingPauseAt: null });
      },

      resumeClock: () => {
        const s = get();
        // Before the hider presses “Start the game” the clock is held at 0.
        if (s.phase === "seeking" && !s.gameStarted) return;
        // Auto-paused for a pending answer: it resumes by itself once the hider responds.
        if (s.pendingQuestion && s.pausedForQuestion) return;
        if (s.clockRunning || (s.phase !== "seeking" && s.phase !== "endgame")) return;
        const playMode = s.config?.playMode ?? "sandbox";
        const pendingPauseAt =
          s.pendingQuestion && s.phase === "seeking" && playMode === "play" && s.config
            ? Date.now() + ANSWER_WINDOW_MIN[s.config.size] * 60_000
            : null;
        set({ clockRunning: true, clockStartedAt: Date.now(), pausedForQuestion: false, pendingPauseAt });
      },

      closeEndModal: () => set({ endModalOpen: false }),
      openEndModal: () => {
        if (get().lastResult) set({ endModalOpen: true });
      },

      pushToast: (kind, title, message) => {
        const id = toastSeq++;
        set({ toasts: [...get().toasts.slice(-3), { id, kind, title, message }] });
      },

      dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
    }),
    {
      name: "hsc-board-chop-v2",
      version: 5,
      // Drop the old 128×128 raster impossible-area mask from saved boards; impossible area
      // is now stored only as exact vector operations (`areaOps`). Also seed the manual /
      // answer rule-out lists for boards saved before those fields existed, and infer
      // `gameStarted` for mid-round saves made before that field was persisted.
      migrate: (persisted) => {
        const state = persisted as { board?: Record<string, unknown> } & Record<string, unknown>;
        if (!state || typeof state !== "object") return persisted;
        const gameStarted = inferGameStarted(state);
        if (!state.board || typeof state.board !== "object") return { ...state, gameStarted };
        const { areaMask: _legacyAreaMask, ...board } = state.board;
        let autoRuledOut = board.autoRuledOut;
        if (!Array.isArray(autoRuledOut)) {
          const stations = Array.isArray(board.stations) ? (board.stations as Array<{ id?: unknown }>) : [];
          let mask: Uint8Array | null = null;
          try {
            mask = typeof board.mask === "string" ? decodeMask(board.mask) : null;
          } catch {
            mask = null;
          }
          autoRuledOut =
            mask && mask.length === stations.length
              ? stations.filter((s, i) => mask![i] === 0 && typeof s?.id === "string").map((s) => s.id as string)
              : [];
        }
        return {
          ...state,
          gameStarted,
          board: {
            ...board,
            areaOps: Array.isArray(board.areaOps) ? board.areaOps : [],
            manualRuledOut: Array.isArray(board.manualRuledOut) ? board.manualRuledOut : [],
            autoRuledOut,
          },
        };
      },
      storage: createJSONStorage(() => (typeof window !== "undefined" && window.localStorage ? window.localStorage : fallbackStorage)),
      partialize: (s) => ({
        screen: s.screen,
        config: s.config,
        phase: s.phase,
        gameStarted: s.gameStarted,
        endgame: s.endgame,
        role: s.role,
        autoAnswer: s.autoAnswer,
        board: s.board,
        seeker: s.seeker,
        hider: s.hider,
        lastQuestionAt: s.lastQuestionAt,
        pendingQuestion: s.pendingQuestion,
        moveFromStationId: s.moveFromStationId,
        draws: s.draws,
        deck: s.deck,
        hand: s.hand,
        discard: s.discard,
        activeCurses: s.activeCurses,
        flags: s.flags,
        bonusMinutes: s.bonusMinutes,
        elapsedSec: s.elapsedSec,
        clockRunning: s.clockRunning,
        clockStartedAt: s.clockStartedAt,
        pausedForQuestion: s.pausedForQuestion,
        pendingPauseAt: s.pendingPauseAt,
        history: s.history,
        expertAsked: s.expertAsked,
        leaderboard: s.leaderboard,
        roundNumber: s.roundNumber,
        lastResult: s.lastResult,
        endModalOpen: s.endModalOpen,
        selectedCategory: s.selectedCategory,
        selectedDefId: s.selectedDefId,
        customDistance: s.customDistance,
      }),
    },
  ),
);

export { formatClock };
