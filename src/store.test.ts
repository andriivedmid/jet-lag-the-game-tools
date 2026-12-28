import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameConfig, PendingQuestion, QuestionDef, TransitStation } from "./types";
import {
  askBlockReason,
  bannedCategoriesOf,
  blockingCurseOf,
  currentStationOf,
  expertAskedInCycle,
  getElapsedSec,
  handLimitOf,
  inferGameStarted,
  useGame,
} from "./store";
import { buildPending } from "./lib/pending";
import { manualAnswerOptions } from "./lib/solver";
import { getDefsFor } from "./data/questions";
import { getCard } from "./data/cards";
import { clearAdminCaches, clearPoiCache, clearStationCache } from "./lib/external";
import { decodeMask } from "./lib/geo";

const SF = { lat: 37.7749, lng: -122.4194 };

const STATIONS: TransitStation[] = [
  { id: "node/1", name: "Near A", lat: 37.78, lng: -122.42, kind: "subway" }, // 0.57 km
  { id: "node/2", name: "Near B", lat: 37.77, lng: -122.412, kind: "rail" }, // 0.85 km
  { id: "node/3", name: "Near C", lat: 37.778, lng: -122.428, kind: "tram" }, // 0.83 km
  { id: "node/4", name: "Far A", lat: 37.792, lng: -122.432, kind: "rail" }, // 2.20 km
  { id: "node/5", name: "Far B", lat: 37.755, lng: -122.41, kind: "bus" }, // 2.36 km
  { id: "node/6", name: "Far C", lat: 37.785, lng: -122.4, kind: "ferry" }, // 2.04 km
];

function config(over: Partial<GameConfig> = {}): GameConfig {
  return {
    mode: "standard",
    size: "small",
    units: "imperial",
    center: { ...SF, label: "San Francisco, CA" },
    radiusKm: 2.5,
    seekerStart: { ...SF },
    hiderStart: { lat: STATIONS[0].lat, lng: STATIONS[0].lng },
    hiderName: "Sam",
    seekerName: "Ben & Adam",
    transitTypes: ["rail", "subway", "tram", "bus", "ferry", "other"],
    ...over,
  };
}

function newRound(over: Partial<GameConfig> = {}, autoAnswer = true, stations: TransitStation[] = STATIONS) {
  const ok = useGame.getState().newGame(config(over), autoAnswer, stations);
  expect(ok).toBe(true);
}

/** Start a round and let the hider press “Start the game” (the normal in-play state). */
function start(over: Partial<GameConfig> = {}, autoAnswer = true, stations: TransitStation[] = STATIONS) {
  newRound(over, autoAnswer, stations);
  expect(useGame.getState().startGame()).toBe(true);
}

function def(mode: "standard" | "expert", size: "small" | "medium" | "large", category: "radar" | "photo" | "matching" | "thermometer" | "weather", indexOrLabel: number | string): QuestionDef {
  const defs = getDefsFor(mode, size, category);
  const d = typeof indexOrLabel === "number" ? defs[indexOrLabel] : defs.find((x) => x.label === indexOrLabel);
  if (!d) throw new Error(`No def ${String(indexOrLabel)} in ${mode}/${size}/${category}`);
  return d;
}

function makePending(d: QuestionDef, custom?: { meters: number; label: string }): PendingQuestion {
  const s = useGame.getState();
  return buildPending(
    d,
    { config: s.config!, seeker: s.seeker, lastQuestionAt: s.lastQuestionAt, history: s.history, expertAsked: s.expertAsked },
    custom,
  );
}

function ask(d: QuestionDef, custom?: { meters: number; label: string }): PendingQuestion {
  const pq = makePending(d, custom);
  useGame.getState().askQuestion(pq);
  return pq;
}

async function askAndAnswer(d: QuestionDef, override?: string): Promise<PendingQuestion> {
  const pq = ask(d);
  const ok = await useGame.getState().answerPending(override);
  expect(ok).toBe(true);
  return pq;
}

function keepFirstOfEachDraw() {
  while (useGame.getState().draws.length) {
    const s = useGame.getState();
    const d = s.draws[0];
    expect(s.keepDraw(d.id, [0])).toBe(true);
  }
}

beforeEach(() => {
  clearAdminCaches();
  clearPoiCache();
  clearStationCache();
  useGame.setState({ leaderboard: [], lastResult: null, endModalOpen: false, toasts: [] });
});
afterEach(() => {
  vi.restoreAllMocks();
  clearAdminCaches();
  clearPoiCache();
});

describe("new game", () => {
  it("starts a Standard round on transit stations: every station possible, 100-card deck, empty hand", () => {
    start();
    const s = useGame.getState();
    expect(s.screen).toBe("game");
    expect(s.phase).toBe("seeking");
    expect(s.role).toBe("seeker");
    expect(s.board!.stations).toHaveLength(6);
    expect(s.board!.remaining).toBe(6);
    expect(s.board!.total).toBe(6);
    expect(s.deck).toHaveLength(100);
    expect(s.hand).toHaveLength(0);
    expect(s.clockRunning).toBe(true);
    expect(s.roundNumber).toBe(1);
    expect(currentStationOf(s)?.name).toBe("Near A");
  });

  it("only keeps stations inside the circular board", () => {
    const outside: TransitStation = { id: "node/99", name: "Outside", lat: 37.9, lng: -122.4194, kind: "rail" };
    start({}, true, [...STATIONS, outside]);
    const s = useGame.getState();
    expect(s.board!.stations.map((x) => x.id)).not.toContain("node/99");
    expect(s.board!.total).toBe(6);
  });

  it("only keeps stations inside the city boundary polygon and honors holes", () => {
    const outer = [
      { lat: 37.72, lng: -122.46 },
      { lat: 37.72, lng: -122.38 },
      { lat: 37.82, lng: -122.38 },
      { lat: 37.82, lng: -122.46 },
    ];
    const hole = [
      { lat: 37.74, lng: -122.42 },
      { lat: 37.74, lng: -122.4 },
      { lat: 37.76, lng: -122.4 },
      { lat: 37.76, lng: -122.42 },
    ];
    const outside: TransitStation = { id: "node/99", name: "Outside", lat: 37.9, lng: -122.4194, kind: "rail" };
    start(
      {
        boundary: [{ outer, holes: [hole] }],
        boundaryName: "Test City",
        boundaryOsmId: 1,
        boundaryAreaSqMi: 47,
        autoSize: true,
      },
      true,
      [...STATIONS, outside],
    );
    const s = useGame.getState();
    const ids = s.board!.stations.map((x) => x.id);
    expect(ids).not.toContain("node/99"); // outside the outer ring
    expect(ids).not.toContain("node/5"); // inside the enclave hole
    expect(ids.sort()).toEqual(["node/1", "node/2", "node/3", "node/4", "node/6"]);
    expect(s.board!.total).toBe(5);
    expect(s.config!.boundaryName).toBe("Test City");
    expect(s.config!.autoSize).toBe(true);
    expect(s.board!.bounds.west).toBeLessThan(-122.45);
  });

  it("refuses to start without stations inside the circle", () => {
    useGame.getState().resetToSetup();
    const res = useGame.getState().newGame(config(), true, []);
    expect(res).toBe(false);
    expect(useGame.getState().screen).toBe("setup");
  });

  it("only includes stations whose transit type is selected", () => {
    const ok = useGame.getState().newGame(config({ transitTypes: ["subway"] }), true, STATIONS);
    expect(ok).toBe(true);
    const s = useGame.getState();
    expect(s.board!.stations.map((x) => x.id)).toEqual(["node/1"]);
    expect(s.board!.total).toBe(1);
    expect(currentStationOf(s)?.kind).toBe("subway");
    // Hider snaps to an allowed station even if the requested spot was another type.
    useGame.getState().resetToSetup();
    useGame.getState().newGame(config({ transitTypes: ["rail", "ferry"], hiderStart: { lat: STATIONS[0].lat, lng: STATIONS[0].lng } }), true, STATIONS);
    const s2 = useGame.getState();
    expect(s2.board!.stations.map((x) => x.kind).sort()).toEqual(["ferry", "rail", "rail"]);
    expect(s2.board!.stations.every((x) => x.kind === "rail" || x.kind === "ferry")).toBe(true);
    expect(currentStationOf(s2)).not.toBeNull();
    expect(["rail", "ferry"]).toContain(currentStationOf(s2)!.kind);
  });

  it("refuses to start when the selected transit types have no stations", () => {
    useGame.getState().resetToSetup();
    const res = useGame.getState().newGame(config({ transitTypes: ["other"] }), true, STATIONS);
    expect(res).toBe(false);
    expect(useGame.getState().screen).toBe("setup");
  });

  it("starts an Expert round with a Veto in hand, 49 cards in deck and 6 stations", () => {
    start({ mode: "expert" });
    const s = useGame.getState();
    expect(s.hand.map((c) => c.defId)).toEqual(["power-veto"]);
    expect(s.deck).toHaveLength(49);
    expect(s.board!.total).toBe(6);
  });

  it("snaps the hider to the nearest station to the requested hideout", () => {
    start({ hiderStart: { lat: 37.7702, lng: -122.4122 } });
    expect(currentStationOf(useGame.getState())?.id).toBe("node/2");
  });

  it("resetToSetup keeps the leaderboard and previous config for prefill", () => {
    start();
    useGame.getState().endRound("gaveup");
    const resultCount = useGame.getState().leaderboard.length;
    useGame.getState().resetToSetup();
    const s = useGame.getState();
    expect(s.screen).toBe("setup");
    expect(s.leaderboard).toHaveLength(resultCount);
    expect(s.config!.center.label).toBe("San Francisco, CA");
  });
});

describe("manually ruling stations out", () => {
  it("toggles a station out and back, updating the station mask and remaining count", () => {
    start();
    const state = useGame.getState();
    expect(state.board!.manualRuledOut).toEqual([]);
    expect(state.board!.autoRuledOut).toEqual([]);
    const idx = state.board!.stations.findIndex((s) => s.id === "node/2");

    state.toggleStationRuledOut("node/2");
    let s = useGame.getState();
    expect(decodeMask(s.board!.mask)[idx]).toBe(0);
    expect(s.board!.remaining).toBe(5);
    expect(s.board!.manualRuledOut).toEqual(["node/2"]);
    expect(s.board!.autoRuledOut).toEqual([]);

    s.toggleStationRuledOut("node/2");
    s = useGame.getState();
    expect(decodeMask(s.board!.mask)[idx]).toBe(1);
    expect(s.board!.remaining).toBe(6);
    expect(s.board!.manualRuledOut).toEqual([]);
  });

  it("only lets the active seeker toggle stations during the seeking phase", () => {
    start();
    useGame.getState().setRole("hider");
    useGame.getState().toggleStationRuledOut("node/2");
    expect(useGame.getState().board!.manualRuledOut).toEqual([]);
    useGame.getState().setRole("seeker");
    useGame.getState().toggleStationRuledOut("node/2");
    expect(useGame.getState().board!.manualRuledOut).toEqual(["node/2"]);
  });

  it("can also mark an answer-eliminated station's hiding zone, but restoring keeps the station ruled out", async () => {
    start();
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    useGame.getState().setRole("seeker");
    let s = useGame.getState();
    const autoIds = s.board!.autoRuledOut!;
    expect(autoIds.length).toBeGreaterThan(0);
    const target = autoIds[0];
    const idx = s.board!.stations.findIndex((st) => st.id === target);
    const remaining = s.board!.remaining;
    expect(decodeMask(s.board!.mask)[idx]).toBe(0);

    // Manually ruling out the zone of an already answer-eliminated station does not subtract twice.
    s.toggleStationRuledOut(target);
    s = useGame.getState();
    expect(s.board!.manualRuledOut).toContain(target);
    expect(s.board!.remaining).toBe(remaining);
    expect(decodeMask(s.board!.mask)[idx]).toBe(0);

    // Undoing the manual zone exclusion keeps the answer-eliminated station ruled out.
    s.toggleStationRuledOut(target);
    s = useGame.getState();
    expect(s.board!.manualRuledOut).not.toContain(target);
    expect(s.board!.autoRuledOut).toContain(target);
    expect(s.board!.remaining).toBe(remaining);
    expect(decodeMask(s.board!.mask)[idx]).toBe(0);
  });
});

describe("radar answers, stations and draws", () => {
  it("records the exact area rule for radar separately from station hiding zones", async () => {
    start();
    expect(useGame.getState().board!.areaOps).toEqual([]);
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    const ops = useGame.getState().board!.areaOps!;
    expect(ops).toHaveLength(1);
    expect(ops[0].kind).toBe("radar");
    // Impossible area is stored only as exact vector operations; there is no raster area mask.
    expect("areaMask" in useGame.getState().board!).toBe(false);
  });

  it("yes: keeps only stations within 1 mi, draws 2 keep 1, then auto-returns to the seeker view", async () => {
    start({}, true);
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    let s = useGame.getState();
    expect(s.pendingQuestion).toBeNull();
    expect(s.history[0].answer).toBe("yes");
    expect(s.history[0].eliminated).toBe(3); // the three far stations are chopped
    expect(s.board!.remaining).toBe(3);
    expect(s.draws).toHaveLength(1);
    expect(s.draws[0].cards).toHaveLength(2);
    expect(s.draws[0].keep).toBe(1);
    expect(s.role).toBe("hider");
    expect(s.keepDraw(s.draws[0].id, [0])).toBe(true);
    s = useGame.getState();
    expect(s.hand).toHaveLength(1);
    expect(s.draws).toHaveLength(0);
    expect(s.role).toBe("seeker");
    expect(s.discard).toHaveLength(1);
  });

  it("no: keeps stations outside the circle and an Expert No pays 4 cards keep 2", async () => {
    start({ mode: "expert", hiderStart: { lat: STATIONS[3].lat, lng: STATIONS[3].lng } }, true);
    await askAndAnswer(def("expert", "small", "radar", "1 mi"));
    const s = useGame.getState();
    expect(s.history[0].answer).toBe("no");
    expect(s.history[0].eliminated).toBe(3); // the three near stations are chopped
    expect(s.board!.remaining).toBe(3);
    expect(s.history[0].reward).toEqual({ draw: 4, keep: 2 });
    expect(s.draws[0].cards).toHaveLength(4);
    expect(s.draws[0].keep).toBe(2);
    expect(s.hand).toHaveLength(1); // starting veto
  });

  it("an Expert Yes only pays 2 cards keep 1", async () => {
    start({ mode: "expert" }, true);
    await askAndAnswer(def("expert", "small", "radar", "1 mi"));
    const s = useGame.getState();
    expect(s.history[0].answer).toBe("yes");
    expect(s.history[0].reward).toEqual({ draw: 2, keep: 1 });
    expect(s.draws[0].keep).toBe(1);
  });

  it("you can keep 0 cards: all drawn cards are discarded and the draw resolves", async () => {
    start({}, true);
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    let s = useGame.getState();
    const drawId = s.draws[0].id;
    expect(s.keepDraw(drawId, [0, 1])).toBe(false); // keep 1 max
    expect(useGame.getState().draws).toHaveLength(1);
    expect(useGame.getState().keepDraw(drawId, [])).toBe(true); // keep none
    s = useGame.getState();
    expect(s.hand).toHaveLength(0);
    expect(s.draws).toHaveLength(0);
    expect(s.discard).toHaveLength(2);
    expect(s.role).toBe("seeker");
  });

  it("keeping more than the keep count is rejected, and hand capacity is enforced", async () => {
    start({}, true);
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    let s = useGame.getState();
    const drawId = s.draws[0].id;
    expect(s.keepDraw(drawId, [0, 1])).toBe(false);
    // Fill the hand to 6 cards while resolving a fresh draw
    useGame.getState().keepDraw(drawId, []);
    useGame.setState({ hand: Array.from({ length: 6 }, (_, i) => ({ uid: `h${i}`, defId: "time-1" })) });
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    s = useGame.getState();
    expect(s.keepDraw(s.draws[0].id, [0])).toBe(false); // no room
    expect(s.keepDraw(s.draws[0].id, [])).toBe(true); // but keeping 0 always works
  });

  it("blocks asking when the hider is over the hand limit, and unblocks after discarding", () => {
    start({}, true);
    useGame.setState({ hand: Array.from({ length: 7 }, (_, i) => ({ uid: `h${i}`, defId: "time-1" })) });
    expect(askBlockReason(useGame.getState())).toContain("over their hand limit");
    useGame.getState().askQuestion(makePending(def("standard", "small", "radar", "1 mi")));
    expect(askBlockReason(useGame.getState())).toContain("hasn't answered");
    useGame.setState({ pendingQuestion: null });
    useGame.getState().discardHandCard("h0");
    expect(askBlockReason(useGame.getState())).toBeNull();
  });
});

describe("repeats, Expert cycle, Veto and Randomize", () => {
  it("expenses standard repeats: second ask pays the reward twice as two separate draws", async () => {
    start({}, false);
    useGame.setState({ role: "hider" });
    const radar = def("standard", "small", "radar", "1 mi");
    const first = await askAndAnswer(radar);
    let s = useGame.getState();
    expect(s.keepDraw(s.draws[0].id, [0])).toBe(true);
    const second = ask(radar);
    expect(second.repeatCount).toBe(1);
    expect(await useGame.getState().answerPending()).toBe(true);
    s = useGame.getState();
    expect(s.history[s.history.length - 1].reward).toEqual({ draw: 4, keep: 2 });
    expect(s.draws).toHaveLength(2);
    expect(s.draws[0].rewardTotal).toBe(2);
    expect(s.draws[1].rewardIndex).toBe(2);
    expect(first.id).not.toBe(second.id);
    expect(s.keepDraw(s.draws[0].id, [0, 1])).toBe(false); // 2 draw, keep 1 per instance
    expect(useGame.getState().keepDraw(s.draws[0].id, [0])).toBe(true);
    s = useGame.getState();
    expect(s.draws).toHaveLength(1);
    expect(s.role).toBe("hider");
    expect(useGame.getState().keepDraw(s.draws[0].id, [])).toBe(true);
    expect(useGame.getState().draws).toHaveLength(0);
  });

  it("Expert cycle blocks a repeat in the UI helper until the category is exhausted, then resets", async () => {
    start({ mode: "expert" }, true);
    const radarDefs = getDefsFor("expert", "small", "radar");
    const radar = radarDefs[0];
    await askAndAnswer(radar);
    let s = useGame.getState();
    expect(expertAskedInCycle(s, "radar").has(radar.id)).toBe(true);
    s.keepDraw(s.draws[0].id, [0]);
    useGame.setState({ expertAsked: { ...useGame.getState().expertAsked, radar: radarDefs.map((d) => d.id) } });
    expect(expertAskedInCycle(useGame.getState(), "radar").size).toBe(0);
    await askAndAnswer(radarDefs[1]);
    s = useGame.getState();
    expect(s.expertAsked.radar).toEqual([radarDefs[1].id]);
  });

  it("Veto resolves with no cards and no chop but still counts as asked in Standard", () => {
    start({}, false);
    useGame.setState({ hand: [{ uid: "v", defId: "power-veto" }, { uid: "t", defId: "time-2" }] });
    const pq = ask(def("standard", "small", "radar", "1 mi"));
    expect(useGame.getState().vetoPending()).toBe(true);
    let s = useGame.getState();
    expect(s.pendingQuestion).toBeNull();
    expect(s.draws).toHaveLength(0);
    expect(s.hand.map((c) => c.uid)).toEqual(["t"]);
    expect(s.discard).toContain("power-veto");
    expect(s.history[0].status).toBe("vetoed");
    expect(s.board!.remaining).toBe(6);
    expect(s.lastQuestionAt).toEqual(pq.at);
    const again = ask(def("standard", "small", "radar", "1 mi"));
    expect(again.askKey).toBe(pq.askKey);
    expect(again.repeatCount).toBe(1);
  });

  it("Veto in Expert does not count toward the category cycle", () => {
    start({ mode: "expert" }, false);
    const radar = def("expert", "small", "radar", 0);
    ask(radar);
    expect(useGame.getState().vetoPending()).toBe(true);
    const s = useGame.getState();
    expect(s.hand).toHaveLength(0);
    expect(expertAskedInCycle(s, "radar").has(radar.id)).toBe(false);
    expect(ask(radar).repeatCount).toBe(0);
  });

  it("Randomize replaces the question with a different unasked one and the original doesn't count", () => {
    start({}, false);
    useGame.setState({ hand: [{ uid: "r", defId: "power-randomize" }] });
    const original = ask(def("standard", "small", "radar", "1 mi"));
    expect(useGame.getState().randomizePending()).toBe(true);
    const s = useGame.getState();
    expect(s.pendingQuestion).not.toBeNull();
    expect(s.pendingQuestion!.id).not.toBe(original.id);
    expect(s.pendingQuestion!.defId).not.toBe(original.defId);
    expect(s.pendingQuestion!.category).toBe("radar");
    expect(s.history[0].status).toBe("randomized");
    expect(s.hand).toHaveLength(0);
  });

  it("Randomize fails without consuming the card when no unasked question fits the spot", () => {
    start({}, false);
    useGame.setState({ hand: [{ uid: "r", defId: "power-randomize" }] });
    const thermo = getDefsFor("standard", "small", "thermometer")[0]; // ½ mi
    ask(thermo);
    // Seeker hasn't travelled, so neither 3 mi alternative nor any other fit; the only other thermometer needs travel.
    expect(useGame.getState().randomizePending()).toBe(false);
    expect(useGame.getState().hand).toHaveLength(1);
    expect(useGame.getState().pendingQuestion?.defId).toBe(thermo.id);
  });
});

describe("photo, field and manual answers", () => {
  it("photo manual: cannot answer pays 2 draw / 1 keep in Expert and never chops stations", async () => {
    start({ mode: "expert" }, false);
    await askAndAnswer(def("expert", "small", "photo", 0), "cannot");
    const s = useGame.getState();
    expect(s.board!.remaining).toBe(6);
    expect(s.history[0].answerLabel).toBe("Can't answer");
    expect(s.history[0].reward).toEqual({ draw: 2, keep: 1 });
    expect(s.draws[0].cards).toHaveLength(2);
  });

  it("photo manual: photo sent pays 1 keep 1 in Expert and does not chop", async () => {
    start({ mode: "expert" }, false);
    await askAndAnswer(def("expert", "small", "photo", 0), "photo");
    const s = useGame.getState();
    expect(s.history[0].answerLabel).toBe("Photo sent");
    expect(s.history[0].reward).toEqual({ draw: 1, keep: 1 });
    expect(s.board!.remaining).toBe(6);
  });

  it("field matching: a No in Expert pays 4/2, doesn't chop, and records the field check", async () => {
    start({ mode: "expert" }, true);
    const field = def("expert", "small", "matching", "Terrestrial ecoregion");
    expect(field.kind).toBe("field-match");
    await askAndAnswer(field, "no");
    const s = useGame.getState();
    expect(s.history[0].answer).toBe("no");
    expect(s.history[0].reward).toEqual({ draw: 4, keep: 2 });
    expect(s.history[0].eliminated).toBe(0);
    expect(s.board!.remaining).toBe(6);
    expect(s.draws[0].cards).toHaveLength(4);
  });

  it("transit line matching is a manual field check in Standard and Expert (never auto-answered or auto-chopped)", async () => {
    for (const mode of ["standard", "expert"] as const) {
      if (mode === "expert") {
        useGame.getState().resetToSetup();
      }
      start({ mode }, false);
      const field = def(mode, "small", "matching", "Transit line");
      expect(field.kind).toBe("field-match");
      const pq = ask(field);
      expect(pq.prompt).toBe("Does my nearest transit line stop at your station?");
      expect(manualAnswerOptions(pq).map((o) => o.label)).toEqual(["Yes, it stops there", "No, it doesn't stop there"]);
      await useGame.getState().answerPending("no");
      const s = useGame.getState();
      expect(s.history[0].answer).toBe("no");
      expect(s.history[0].answerLabel).toBe("No · doesn't stop there");
      expect(s.history[0].eliminated).toBe(0);
      expect(s.board!.remaining).toBe(6);
      expect(s.board!.areaOps).toEqual([]);
    }
  });
});

describe("administrative divisions in the store", () => {
  it("Expert 2nd admin division auto-chops stations in other counties and keeps the hider's station", async () => {
    const ring = (south: number, west: number, north: number, east: number) => [
      { lat: south, lon: west },
      { lat: south, lon: east },
      { lat: north, lon: east },
      { lat: north, lon: west },
      { lat: south, lon: west },
    ];
    const rel = (id: number, level: number, name: string, box: Array<{ lat: number; lon: number }>) => ({
      type: "relation",
      id,
      tags: { boundary: "administrative", admin_level: String(level), name },
      members: [{ type: "way", role: "outer", geometry: box }],
    });
    // County A covers Near A, Near B, Far B, Far C; County B covers Near C and Far A.
    const relations = [
      rel(2, 2, "Countryland", ring(37.74, -122.45, 37.81, -122.39)),
      rel(4, 4, "State X", ring(37.74, -122.45, 37.81, -122.39)),
      rel(100, 6, "County A", ring(37.75, -122.424, 37.79, -122.395)),
      rel(101, 6, "County B", ring(37.775, -122.435, 37.795, -122.425)),
      rel(200, 8, "City 0", ring(37.775, -122.425, 37.785, -122.415)),
    ];
    const seekerAreas = [
      { level: 2, id: "3600000002", name: "Countryland" },
      { level: 4, id: "3600000004", name: "State X" },
      { level: 6, id: "3600000100", name: "County A" },
      { level: 8, id: "3600000200", name: "City 0" },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: string }) => {
        const body = decodeURIComponent(String(init?.body ?? ""));
        const elements = body.includes("is_in(")
          ? seekerAreas.map((a) => ({ type: "area", id: Number(a.id), tags: { admin_level: String(a.level), name: a.name } }))
          : relations;
        return new Response(JSON.stringify({ elements }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    start({ mode: "expert" }, true);
    const adminDef = def("expert", "small", "matching", "2nd admin. division");
    expect(adminDef.kind).toBe("admin-match");
    const pq = await askAndAnswer(adminDef);
    const s = useGame.getState();
    expect(pq.params.adminRank).toBe(2);
    expect(s.history[0].answer).toBe("yes");
    expect(s.history[0].eliminated).toBe(2); // Near C and Far A are in County B
    expect(s.board!.remaining).toBe(4);
    const mask = Array.from(atob(s.board!.mask)).map((c) => c.charCodeAt(0));
    expect(mask).toEqual([1, 1, 0, 0, 1, 1]);
    expect(useGame.getState().history[0].detail).toContain("County A");
  });
});

describe("curses & power-ups", () => {
  it("free-question curse blocks questions until cleared, then next question draws no cards", async () => {
    start({}, true);
    useGame.setState({ hand: [{ uid: "fc", defId: "c-impressionable-consumer" }, { uid: "t", defId: "time-2" }] });
    expect(useGame.getState().castCurse("fc", {}).ok).toBe(true);
    let s = useGame.getState();
    expect(blockingCurseOf(s)?.title).toBe("Curse of the Impressionable Consumer");
    expect(askBlockReason(s)).toContain("Impressionable Consumer");
    useGame.getState().clearCurse(s.activeCurses[0].id);
    s = useGame.getState();
    expect(s.flags.freeNextQuestion).toBe(true);
    const beforeDeck = s.deck.length;
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    s = useGame.getState();
    expect(s.history[0].reward).toBeNull();
    expect(s.draws).toHaveLength(0);
    expect(s.flags.freeNextQuestion).toBe(false);
    expect(s.deck.length).toBe(beforeDeck);
    expect(s.hand.map((c) => c.uid)).toEqual(["t"]);
    expect(s.board!.remaining).toBe(3); // board still gets chopped
  });

  it("Overflowing Chalice: costs a discard, adds +1 draw on the next three reward draws", async () => {
    start({}, true);
    useGame.setState({
      hand: [{ uid: "oc", defId: "c-overflowing-chalice" }, { uid: "t", defId: "time-2" }],
      deck: [...Array(10).fill("time-1"), ...useGame.getState().deck],
    });
    expect(useGame.getState().castCurse("oc", {}).ok).toBe(false);
    expect(useGame.getState().castCurse("oc", { costCards: ["t"] }).ok).toBe(true);
    expect(useGame.getState().activeCurses[0].charges).toBe(3);
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    let s = useGame.getState();
    expect(s.draws[0].cards).toHaveLength(3);
    expect(s.activeCurses[0].charges).toBe(2);
    expect(s.keepDraw(s.draws[0].id, [0])).toBe(true);
    await askAndAnswer(def("standard", "small", "radar", "3 mi"));
    s = useGame.getState();
    expect(s.draws[0].cards).toHaveLength(3);
    expect(s.activeCurses[0].charges).toBe(1);
  });

  it("Pocketwatch: lowers hand limit by 1 and lets any number of time bonuses count as 1 kept card", async () => {
    start({}, true);
    useGame.setState({
      hand: [{ uid: "pw", defId: "x-pocketwatch" }],
      deck: ["time-2", "time-1", "time-3", ...useGame.getState().deck],
    });
    expect(useGame.getState().castCurse("pw", {}).ok).toBe(true);
    expect(handLimitOf(useGame.getState())).toBe(5);
    expect(useGame.getState().activeCurses[0].special).toBe("pocketwatch");
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    let s = useGame.getState();
    expect(s.draws[0].allowUnlimitedTimeBonuses).toBe(true);
    expect(s.draws[0].cards).toEqual(["time-2", "time-1"]);
    expect(s.keepDraw(s.draws[0].id, [0, 1])).toBe(true); // two time bonuses = one keep slot
    s = useGame.getState();
    expect(s.hand.map((c) => c.defId)).toEqual(["time-2", "time-1"]);
  });

  it("Pocketwatch allows keeping 0 cards and rejects too many non-time cards", async () => {
    start({}, true);
    useGame.setState({
      hand: [{ uid: "pw", defId: "x-pocketwatch" }],
      deck: ["time-2", "power-veto", "time-3", "c-cairn", ...useGame.getState().deck],
    });
    useGame.getState().castCurse("pw", {});
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    let s = useGame.getState();
    expect(s.draws[0].cards).toEqual(["time-2", "power-veto"]);
    expect(s.keepDraw(s.draws[0].id, [0, 1])).toBe(false); // time + other = 2 slots > 1
    expect(s.keepDraw(s.draws[0].id, [])).toBe(true); // keep none
    s = useGame.getState();
    expect(s.hand).toHaveLength(0);
    expect(s.discard).toEqual(expect.arrayContaining(["time-2", "power-veto"]));
  });

  it("Sandman: discards non-time cards from hand and strips non-time cards from the deck", () => {
    start({}, true);
    useGame.setState({
      hand: [
        { uid: "sm", defId: "x-sandman" },
        { uid: "t", defId: "time-2" },
        { uid: "v", defId: "power-veto" },
        { uid: "c", defId: "c-cairn" },
      ],
    });
    expect(useGame.getState().castCurse("sm", {}).ok).toBe(true);
    const s = useGame.getState();
    expect(s.hand.map((c) => c.uid)).toEqual(["t"]);
    expect(s.discard).toEqual(expect.arrayContaining(["x-sandman", "power-veto", "c-cairn"]));
    expect(s.deck.length).toBeGreaterThan(0);
    expect(s.deck.every((id) => getCard(id).kind === "time")).toBe(true);
    expect(s.activeCurses[0].special).toBe("sandman");
  });

  it("Drained Brain: discards the hand, requires a ban choice, blocks that category and not the pending one", () => {
    start({}, false);
    useGame.setState({
      hand: [
        { uid: "db", defId: "c-drained-brain" },
        { uid: "t", defId: "time-2" },
        { uid: "t2", defId: "time-3" },
      ],
    });
    expect(useGame.getState().castCurse("db", {}).ok).toBe(false);
    expect(useGame.getState().hand).toHaveLength(3);
    expect(useGame.getState().castCurse("db", { banCategory: "radar" }).ok).toBe(true);
    let s = useGame.getState();
    expect(s.hand).toHaveLength(0);
    expect(bannedCategoriesOf(s).has("radar")).toBe(true);
    expect(s.activeCurses[0].special).toBe("drained-brain");
    useGame.getState().clearCurse(s.activeCurses[0].id);
    expect(useGame.getState().activeCurses).toHaveLength(1); // can't be cleared manually

    useGame.getState().resetToSetup();
    start({}, false);
    const radar = ask(def("standard", "small", "radar", "1 mi"));
    useGame.setState({ hand: [{ uid: "db2", defId: "c-drained-brain" }] });
    const blocked = useGame.getState().castCurse("db2", { banCategory: radar.category });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error).toContain("waiting for an answer");
    expect(useGame.getState().hand).toHaveLength(1);
  });

  it("Spotty Memory: discards a time bonus, rolls a disabled category and rerolls after answering", async () => {
    const spy = vi.spyOn(Math, "random").mockReturnValue(0.05);
    start({}, true);
    useGame.setState({
      hand: [{ uid: "sp", defId: "c-spotty-memory" }, { uid: "t", defId: "time-2" }],
    });
    expect(useGame.getState().castCurse("sp", {}).ok).toBe(false);
    expect(useGame.getState().castCurse("sp", { costCards: ["t"] }).ok).toBe(true);
    let s = useGame.getState();
    expect(s.activeCurses[0].special).toBe("spotty-memory");
    expect(s.activeCurses[0].category).toBe("radar"); // first category, random = 0.05
    // Move the rolled ban to photo so radar can be asked; after the answer it should reroll to the first non-radar category (thermometer).
    useGame.setState({ activeCurses: s.activeCurses.map((c) => (c.special === "spotty-memory" ? { ...c, category: "photo" as const } : c)) });
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    s = useGame.getState();
    expect(s.activeCurses.find((c) => c.special === "spotty-memory")?.category).toBe("thermometer");
    spy.mockRestore();
  });

  it("dice curses: a safe roll fizzles, an unsafe roll becomes active, only one blocking curse at a time, bonus claim", () => {
    const spy = vi.spyOn(Math, "random").mockReturnValue(0.7); // d6 = 5, safe for 'high'
    start({}, true);
    useGame.setState({ hand: [{ uid: "et", defId: "c-endless-tumble" }, { uid: "cg", defId: "c-cairn" }] });
    const safe = useGame.getState().castCurse("et", {});
    expect(safe.ok).toBe(true);
    if (safe.ok) {
      expect(safe.rolled).toBe(5);
      expect(safe.safe).toBe(true);
      expect(safe.cast).toBe(false);
    }
    expect(useGame.getState().activeCurses).toHaveLength(0);
    expect(useGame.getState().hand.map((c) => c.uid)).toEqual(["cg"]);
    spy.mockReturnValue(0.3); // d6 = 2, unsafe
    useGame.setState({ hand: [{ uid: "et2", defId: "c-endless-tumble" }, { uid: "cg", defId: "c-cairn" }] });
    const unsafe = useGame.getState().castCurse("et2", {});
    expect(unsafe.ok && unsafe.cast).toBe(true);
    let s = useGame.getState();
    expect(s.activeCurses).toHaveLength(1);
    expect(s.activeCurses[0].title).toBe("Curse of the Endless Tumble");
    expect(s.activeCurses[0].bonus?.minutes).toBe(10);
    const conflict = useGame.getState().castCurse("cg", {});
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.error).toContain("already blocking");
    const cid = s.activeCurses[0].id;
    useGame.getState().claimCurseBonus(cid);
    s = useGame.getState();
    expect(s.bonusMinutes).toBe(10);
    expect(s.activeCurses[0].bonus?.claimed).toBe(true);
    useGame.getState().clearCurse(cid);
    expect(useGame.getState().activeCurses).toHaveLength(0);
    expect(useGame.getState().castCurse("cg", {}).ok).toBe(true);
    spy.mockRestore();
  });

  it("power-ups: Discard 1 Draw 2, Expansion, Duplicate", () => {
    start({}, true);
    useGame.setState({
      hand: [
        { uid: "dd", defId: "power-discard1" },
        { uid: "a", defId: "time-1" },
        { uid: "b", defId: "time-2" },
      ],
      deck: ["time-5", "time-4", ...useGame.getState().deck],
    });
    expect(useGame.getState().playDiscardDraw("dd", [])).toBe(false);
    expect(useGame.getState().playDiscardDraw("dd", ["a"])).toBe(true);
    let s = useGame.getState();
    expect(s.hand).toHaveLength(3);
    expect(s.hand[0].uid).toBe("b");
    expect(s.hand.map((c) => c.defId)).toEqual(["time-2", "time-5", "time-4"]);
    expect(s.discard).toEqual(expect.arrayContaining(["power-discard1", "time-1"]));

    useGame.setState({ hand: [{ uid: "ex", defId: "power-expand" }], deck: ["time-3", ...s.deck] });
    expect(useGame.getState().playExpand("ex")).toBe(true);
    s = useGame.getState();
    expect(s.flags.handLimitDelta).toBe(1);
    expect(handLimitOf(s)).toBe(7);
    expect(s.hand.map((c) => c.defId)).toEqual(["time-3"]);

    useGame.setState({
      hand: [
        { uid: "dup", defId: "power-duplicate" },
        { uid: "tb", defId: "time-3" },
      ],
    });
    expect(useGame.getState().playDuplicate("dup", "tb")).toBe(true);
    s = useGame.getState();
    expect(s.hand).toHaveLength(2);
    expect(s.hand.find((c) => c.uid === "dup")).toMatchObject({ defId: "time-3", isCopy: true });
  });

  it("Move: discards the hand, pauses the clock, requires a different station, then resets stations and resumes", async () => {
    start({}, true);
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    useGame.getState().keepDraw(useGame.getState().draws[0].id, [0]);
    expect(useGame.getState().board!.remaining).toBe(3);
    useGame.setState({ hand: [{ uid: "mv", defId: "power-move" }, { uid: "x", defId: "time-1" }] });
    expect(useGame.getState().playMove("mv")).toBe(true);
    let s = useGame.getState();
    expect(s.phase).toBe("moving");
    expect(s.clockRunning).toBe(false);
    expect(s.hand).toHaveLength(0);
    expect(s.pickMode).toBe("hider");
    expect(s.moveFromStationId).toBe("node/1");
    expect(currentStationOf(s)?.id).toBe("node/1");
    useGame.getState().confirmMove(); // still at old station → refused
    expect(useGame.getState().phase).toBe("moving");
    // Pick Near B (which was previously eliminated) → Move allows any other station
    expect(useGame.getState().setHider({ lat: STATIONS[1].lat, lng: STATIONS[1].lng })).toBe(true);
    expect(currentStationOf(useGame.getState())?.id).toBe("node/2");
    useGame.getState().confirmMove();
    s = useGame.getState();
    expect(s.phase).toBe("seeking");
    expect(s.board!.remaining).toBe(6);
    expect(s.clockRunning).toBe(true);
    expect(s.lastQuestionAt).toBeNull();
    expect(s.moveFromStationId).toBeNull();
    expect(currentStationOf(s)?.id).toBe("node/2");
  });

  it("locks the hideout during seeking once the hider has pressed Start the game", async () => {
    start({}, true);
    await askAndAnswer(def("standard", "small", "radar", "1 mi")); // keeps Near A/B/C, chops Far A/B/C
    useGame.getState().keepDraw(useGame.getState().draws[0].id, []);
    const before = { ...useGame.getState().hider };
    expect(useGame.getState().setHider({ lat: STATIONS[4].lat, lng: STATIONS[4].lng })).toBe(false);
    expect(useGame.getState().setHider({ lat: STATIONS[4].lat, lng: STATIONS[4].lng }, { stationId: STATIONS[4].id })).toBe(false);
    expect(useGame.getState().hider).toEqual(before);
  });
});

describe("play modes", () => {
  it("Play mode locks the chosen side (seeker or hider) and never auto-answers", () => {
    const ok = useGame.getState().newGame(config({ playMode: "play", playRole: "hider" }), true, STATIONS);
    expect(ok).toBe(true);
    let s = useGame.getState();
    expect(s.role).toBe("hider");
    expect(s.autoAnswer).toBe(false);
    s.setRole("seeker");
    expect(useGame.getState().role).toBe("hider"); // role locked in Play mode
    s.setAutoAnswer(true);
    expect(useGame.getState().autoAnswer).toBe(false);

    useGame.getState().resetToSetup();
    useGame.getState().newGame(config({ playMode: "play", playRole: "seeker" }), true, STATIONS);
    s = useGame.getState();
    expect(s.role).toBe("seeker");
    expect(s.autoAnswer).toBe(false);
    s.setRole("hider");
    expect(useGame.getState().role).toBe("seeker");
  });

  it("Try mode forces instant answers on and adds 10 min (Small/Medium) or 20 min (Large) per auto-answered question", async () => {
    start({ playMode: "try" }, false);
    useGame.getState().pauseClock();
    expect(useGame.getState().autoAnswer).toBe(true);
    const before = useGame.getState().elapsedSec;
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    const s = useGame.getState();
    expect(s.elapsedSec - before).toBe(10 * 60);
    expect(s.history[0].detail).toContain("+10 min");
    expect(s.autoAnswer).toBe(true);
    expect(s.role).toBe("seeker"); // Try is two-device: the seeker device never jumps to the hider
    s.setRole("hider");
    expect(useGame.getState().role).toBe("seeker"); // role locked in Try just like Play
    s.setAutoAnswer(false);
    expect(useGame.getState().autoAnswer).toBe(true);
  });

  it("Try mode requires a Veto/Randomize card to use them, but confirming always works without one", async () => {
    start({ playMode: "try", playRole: "hider" }, true);
    expect(useGame.getState().role).toBe("hider");
    expect(useGame.getState().hand).toHaveLength(0); // no Veto / Randomize cards in hand

    const first = ask(def("standard", "small", "radar", "1 mi"));
    expect(useGame.getState().pendingQuestion?.id).toBe(first.id);
    expect(useGame.getState().vetoPending()).toBe(false);
    expect(useGame.getState().randomizePending()).toBe(false);
    let s = useGame.getState();
    expect(s.pendingQuestion?.id).toBe(first.id); // both refused, question still pending
    expect(s.history.some((h) => h.status === "vetoed" || h.status === "randomized")).toBe(false);
    expect(s.hand).toHaveLength(0);

    // The confirmation itself is always available with no cards in hand.
    expect(await useGame.getState().answerPending()).toBe(true);
    s = useGame.getState();
    expect(s.pendingQuestion).toBeNull();
    expect(s.history.at(-1)?.status).toBe("answered");
    expect(s.elapsedSec).toBeGreaterThanOrEqual(10 * 60); // Try confirm penalty
  });

  it("Try mode veto spends the Veto card, adds 10 min and resumes the paused clock", () => {
    start({ mode: "expert", playMode: "try", playRole: "hider" }, true);
    expect(useGame.getState().hand.map((c) => c.defId)).toEqual(["power-veto"]);
    ask(def("expert", "small", "radar", 0));
    useGame.setState({ elapsedSec: 100 });
    expect(useGame.getState().vetoPending()).toBe(true);
    const s = useGame.getState();
    expect(s.pendingQuestion).toBeNull();
    expect(s.history.at(-1)?.status).toBe("vetoed");
    expect(s.history.at(-1)?.detail).toContain("+10 min");
    expect(s.hand).toHaveLength(0);
    expect(s.discard).toContain("power-veto");
    expect(s.elapsedSec).toBe(100 + 10 * 60);
    expect(s.pausedForQuestion).toBe(false);
    expect(s.clockRunning).toBe(true);
    expect(s.clockStartedAt).not.toBeNull();
  });

  it("Try mode randomize spends the card, adds 10 min, and keeps the replacement pending (clock stays paused)", () => {
    start({ playMode: "try", playRole: "hider" }, true);
    useGame.setState({ hand: [{ uid: "rnd", defId: "power-randomize" }, { uid: "v", defId: "power-veto" }] });
    const first = ask(def("standard", "small", "radar", "1 mi"));
    useGame.setState({ elapsedSec: 50 });
    expect(useGame.getState().randomizePending()).toBe(true);
    const s = useGame.getState();
    expect(s.pendingQuestion).not.toBeNull();
    expect(s.pendingQuestion!.id).not.toBe(first.id);
    expect(s.history.at(-1)?.status).toBe("randomized");
    expect(s.history.at(-1)?.detail).toContain("+10 min");
    // Only the Randomize card was spent; the Veto stays in hand.
    expect(s.hand.map((c) => c.defId)).toEqual(["power-veto"]);
    expect(s.discard).toContain("power-randomize");
    expect(s.elapsedSec).toBe(50 + 10 * 60);
    expect(s.clockRunning).toBe(false); // Try stays paused while the replacement waits for the hider
    expect(s.pausedForQuestion).toBe(true);
    expect(s.pendingPauseAt).toBeNull();
  });

  it("Play mode: after the answer window expires, Veto or Randomize resumes the clock, adds 10 min, and Randomize restarts the countdown", () => {
    // Veto after expiry
    start({ playMode: "play", playRole: "seeker" }, false);
    useGame.setState({ hand: [{ uid: "v", defId: "power-veto" }] });
    ask(def("standard", "small", "radar", "1 mi"));
    const now1 = Date.now();
    useGame.setState({ elapsedSec: 30, clockStartedAt: now1 - 601_000, pendingPauseAt: now1 - 1000, clockRunning: true });
    expect(useGame.getState().checkAnswerWindow()).toBe(true);
    expect(useGame.getState().clockRunning).toBe(false);
    expect(useGame.getState().pausedForQuestion).toBe(true);
    expect(useGame.getState().elapsedSec).toBeGreaterThanOrEqual(630);
    expect(useGame.getState().vetoPending()).toBe(true);
    let s = useGame.getState();
    expect(s.pendingQuestion).toBeNull();
    expect(s.hand).toHaveLength(0);
    expect(s.discard).toContain("power-veto");
    expect(s.clockRunning).toBe(true);
    expect(s.pausedForQuestion).toBe(false);
    expect(s.pendingPauseAt).toBeNull();
    expect(s.elapsedSec).toBeGreaterThanOrEqual(630 + 10 * 60);
    expect(s.elapsedSec).toBeLessThanOrEqual(630 + 10 * 60 + 2);

    // Randomize after expiry
    useGame.getState().resetToSetup();
    start({ playMode: "play", playRole: "seeker" }, false);
    useGame.setState({ hand: [{ uid: "r", defId: "power-randomize" }] });
    const first = ask(def("standard", "small", "radar", "1 mi"));
    const now2 = Date.now();
    useGame.setState({ elapsedSec: 30, clockStartedAt: now2 - 601_000, pendingPauseAt: now2 - 1000, clockRunning: true });
    expect(useGame.getState().checkAnswerWindow()).toBe(true);
    expect(useGame.getState().clockRunning).toBe(false);
    const beforeRandomize = Date.now();
    expect(useGame.getState().randomizePending()).toBe(true);
    s = useGame.getState();
    expect(s.pendingQuestion).not.toBeNull();
    expect(s.pendingQuestion!.id).not.toBe(first.id);
    expect(s.history.at(-1)?.status).toBe("randomized");
    expect(s.history.at(-1)?.detail).toContain("+10 min");
    expect(s.hand).toHaveLength(0);
    expect(s.discard).toContain("power-randomize");
    expect(s.clockRunning).toBe(true);
    expect(s.pausedForQuestion).toBe(false);
    expect(s.elapsedSec).toBeGreaterThanOrEqual(630 + 10 * 60);
    expect(s.elapsedSec).toBeLessThanOrEqual(630 + 10 * 60 + 50);
    // Fresh 10-minute answer window (Small board) begins again for the replacement.
    expect(s.pendingPauseAt).not.toBeNull();
    expect(s.pendingPauseAt! - beforeRandomize).toBeGreaterThanOrEqual(10 * 60_000 - 100);
    expect(s.pendingPauseAt! - beforeRandomize).toBeLessThanOrEqual(10 * 60_000 + 500);
  });

  it("Play mode: Randomize while the answer window is still running adds 10 min and restarts the countdown", () => {
    start({ playMode: "play", playRole: "seeker" }, false);
    useGame.setState({ hand: [{ uid: "r", defId: "power-randomize" }] });
    const first = ask(def("standard", "small", "radar", "1 mi"));
    const oldDeadline = useGame.getState().pendingPauseAt!;
    useGame.setState({ pendingPauseAt: oldDeadline - 8 * 60_000 }); // nearly expired
    expect(useGame.getState().clockRunning).toBe(true);
    const before = Date.now();
    expect(useGame.getState().randomizePending()).toBe(true);
    const s = useGame.getState();
    expect(s.pendingQuestion).not.toBeNull();
    expect(s.pendingQuestion!.id).not.toBe(first.id);
    expect(s.clockRunning).toBe(true); // still running, never paused
    expect(s.elapsedSec).toBe(10 * 60);
    // New full 10-minute window from now, not the old near-expired deadline.
    expect(s.pendingPauseAt! - before).toBeGreaterThanOrEqual(10 * 60_000 - 100);
    expect(s.pendingPauseAt! - before).toBeLessThanOrEqual(10 * 60_000 + 500);
  });

  it("Sandbox veto still needs and spends the Veto card but adds no time penalty", () => {
    start({ playMode: "sandbox" }, false);
    useGame.setState({ hand: [{ uid: "v", defId: "power-veto" }], elapsedSec: 100 });
    useGame.getState().pauseClock();
    ask(def("standard", "small", "radar", "1 mi"));
    expect(useGame.getState().vetoPending()).toBe(true);
    const s = useGame.getState();
    expect(s.hand).toHaveLength(0);
    expect(s.discard).toContain("power-veto");
    expect(s.elapsedSec).toBe(100);
    expect(s.clockRunning).toBe(false); // manual pause still respected
  });

  it("Try/Play hiders stay in the hider view after keeping reward cards (only Sandbox hops back to seeker)", async () => {
    // Try mode: hider confirms an auto-answer, gets a reward draw, picks cards -> still hider.
    start({ playMode: "try", playRole: "hider" }, true);
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    expect(useGame.getState().role).toBe("hider");
    expect(useGame.getState().draws.length).toBeGreaterThan(0);
    while (useGame.getState().draws.length > 0) {
      const s = useGame.getState();
      expect(s.keepDraw(s.draws[0].id, [])).toBe(true);
      expect(useGame.getState().role).toBe("hider");
    }

    // Play mode: same — fixed roles, never switches to seeker.
    useGame.getState().resetToSetup();
    start({ playMode: "play", playRole: "hider" }, false);
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    expect(useGame.getState().role).toBe("hider");
    const draw = useGame.getState().draws[0];
    expect(useGame.getState().keepDraw(draw.id, [0])).toBe(true);
    expect(useGame.getState().role).toBe("hider");

    // Sandbox with instant answers stays convenient: draw picker on hider view, then back to seeker.
    useGame.getState().resetToSetup();
    start({ playMode: "sandbox" }, true);
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    expect(useGame.getState().role).toBe("hider"); // Sandbox auto-answer shows the hider draw picker
    while (useGame.getState().draws.length > 0) {
      const s = useGame.getState();
      expect(s.keepDraw(s.draws[0].id, [])).toBe(true);
    }
    expect(useGame.getState().role).toBe("seeker");
  });

  it("infers gameStarted for mid-round saves from before gameStarted was persisted", () => {
    const preStart = {
      screen: "game",
      phase: "seeking",
      clockRunning: false,
      clockStartedAt: null,
      elapsedSec: 0,
      history: [],
      draws: [],
      discard: [],
      pendingQuestion: null,
    };
    expect(inferGameStarted(preStart)).toBe(false);
    expect(inferGameStarted({ ...preStart, elapsedSec: 2290 })).toBe(true);
    expect(inferGameStarted({ ...preStart, clockRunning: true, clockStartedAt: Date.now() })).toBe(true);
    expect(inferGameStarted({ ...preStart, history: [{ status: "answered" }] })).toBe(true);
    expect(inferGameStarted({ ...preStart, draws: [{ id: "d" }] })).toBe(true);
    expect(inferGameStarted({ ...preStart, pendingQuestion: { id: "q" } })).toBe(true);
    expect(inferGameStarted({ ...preStart, phase: "endgame" })).toBe(true);
    expect(inferGameStarted({ ...preStart, screen: "setup", elapsedSec: 100 })).toBe(false);
    // An explicit boolean always wins (including a legitimately unstarted game).
    expect(inferGameStarted({ ...preStart, elapsedSec: 2290, gameStarted: false })).toBe(false);
    expect(inferGameStarted({ ...preStart, gameStarted: true })).toBe(true);
  });

  it("Try mode adds real travel minutes to the clock; Sandbox ignores travel time", () => {
    start({ playMode: "try" }, false);
    useGame.getState().pauseClock();
    useGame.setState({ elapsedSec: 100 });
    useGame.getState().addTravelMinutes(18.5);
    expect(useGame.getState().elapsedSec).toBe(100 + Math.round(18.5 * 60));
    useGame.getState().addTravelMinutes(-5);
    expect(useGame.getState().elapsedSec).toBe(100 + Math.round(18.5 * 60));

    useGame.getState().resetToSetup();
    start({ playMode: "sandbox" }, false);
    useGame.getState().pauseClock();
    useGame.setState({ elapsedSec: 100 });
    useGame.getState().addTravelMinutes(20);
    expect(useGame.getState().elapsedSec).toBe(100);
  });
});

describe("hider starts the game", () => {
  it("waits with the clock at 0, lets the hider move freely, and blocks questions until Start the game", () => {
    newRound({ playMode: "play", playRole: "hider" });
    let s = useGame.getState();
    expect(s.gameStarted).toBe(false);
    expect(s.clockRunning).toBe(false);
    expect(s.clockStartedAt).toBeNull();
    expect(s.elapsedSec).toBe(0);
    expect(askBlockReason(s)).toContain("Start the game");
    expect(s.enterEndgame()).toBe(false);

    // The hider can move whenever and as often as they like before pressing Start.
    expect(s.setHider({ lat: STATIONS[1].lat, lng: STATIONS[1].lng })).toBe(true);
    expect(currentStationOf(useGame.getState())?.id).toBe("node/2");
    expect(useGame.getState().setHider({ lat: STATIONS[3].lat, lng: STATIONS[3].lng })).toBe(true);
    expect(currentStationOf(useGame.getState())?.id).toBe("node/4");
    s = useGame.getState();
    expect(s.gameStarted).toBe(false);
    expect(s.clockRunning).toBe(false);
    expect(s.clockStartedAt).toBeNull();
    expect(askBlockReason(s)).toContain("Start the game");

    // Move can't be played before the game starts either.
    useGame.setState({ hand: [{ uid: "mv", defId: "power-move" }] });
    expect(useGame.getState().playMove("mv")).toBe(false);
    expect(useGame.getState().phase).toBe("seeking");
  });

  it("pressing Start the game sets the clock to 0, starts it, and locks the hideout until a Move card is played", () => {
    newRound({ playMode: "play", playRole: "hider" });
    useGame.getState().setHider({ lat: STATIONS[0].lat, lng: STATIONS[0].lng });
    const startedAt = Date.now();
    expect(useGame.getState().startGame()).toBe(true);
    let s = useGame.getState();
    expect(s.gameStarted).toBe(true);
    expect(s.elapsedSec).toBe(0);
    expect(s.clockRunning).toBe(true);
    expect(s.clockStartedAt).not.toBeNull();
    expect(s.clockStartedAt!).toBeGreaterThanOrEqual(startedAt);
    expect(askBlockReason(s)).toBeNull();

    // Hideout is locked: moving during seeking is refused and leaves station/clock intact.
    const lockedAt = { ...s.hider };
    expect(s.setHider({ lat: STATIONS[2].lat, lng: STATIONS[2].lng })).toBe(false);
    expect(s.setHider({ lat: STATIONS[2].lat, lng: STATIONS[2].lng }, { stationId: STATIONS[2].id })).toBe(false);
    expect(useGame.getState().hider).toEqual(lockedAt);
    expect(useGame.getState().clockRunning).toBe(true);

    // Pressing Start again does nothing (it never resets a clock that is already running).
    useGame.setState({ elapsedSec: 42 });
    expect(useGame.getState().startGame()).toBe(false);
    expect(useGame.getState().elapsedSec).toBe(42);

    // Playing Move unlocks relocation only for that move; confirming relocks the hideout.
    useGame.setState({ hand: [{ uid: "mv", defId: "power-move" }] });
    expect(useGame.getState().playMove("mv")).toBe(true);
    expect(useGame.getState().phase).toBe("moving");
    expect(useGame.getState().setHider({ lat: STATIONS[2].lat, lng: STATIONS[2].lng })).toBe(true);
    expect(currentStationOf(useGame.getState())?.id).toBe("node/3");
    useGame.getState().confirmMove();
    s = useGame.getState();
    expect(s.phase).toBe("seeking");
    expect(s.gameStarted).toBe(true);
    expect(s.clockRunning).toBe(true);
    expect(currentStationOf(s)?.id).toBe("node/3");
    expect(s.setHider({ lat: STATIONS[0].lat, lng: STATIONS[0].lng })).toBe(false);
    expect(currentStationOf(useGame.getState())?.id).toBe("node/3");
  });

  it("covers Try and Sandbox too: the clock stays at 0 until the hider presses Start the game", () => {
    for (const playMode of ["try", "sandbox"] as const) {
      newRound({ playMode });
      let s = useGame.getState();
      expect(s.gameStarted).toBe(false);
      expect(s.clockRunning).toBe(false);
      expect(s.clockStartedAt).toBeNull();
      expect(s.elapsedSec).toBe(0);
      expect(askBlockReason(s)).toContain("Start the game");
      s.resumeClock(); // manual resume can't start the clock before Start the game
      expect(useGame.getState().clockRunning).toBe(false);
      expect(useGame.getState().startGame()).toBe(true);
      s = useGame.getState();
      expect(s.gameStarted).toBe(true);
      expect(s.clockRunning).toBe(true);
      expect(s.elapsedSec).toBe(0);
      expect(askBlockReason(s)).toBeNull();
    }
  });
});

describe("clock pauses while waiting for an answer", () => {
  it("Try mode auto-pauses immediately when a question is pending, then resumes once answered", async () => {
    start({ playMode: "try" }, true);
    expect(useGame.getState().clockRunning).toBe(true);
    const pq = ask(def("standard", "small", "radar", "1 mi"));
    let s = useGame.getState();
    expect(s.pendingQuestion?.id).toBe(pq.id);
    expect(s.clockRunning).toBe(false);
    expect(s.pausedForQuestion).toBe(true);
    expect(s.pendingPauseAt).toBeNull();
    expect(s.clockStartedAt).toBeNull();
    // Manual resume can't bypass the pending-answer pause in Try mode.
    s.resumeClock();
    expect(useGame.getState().clockRunning).toBe(false);
    await useGame.getState().answerPending();
    s = useGame.getState();
    expect(s.pendingQuestion).toBeNull();
    expect(s.pausedForQuestion).toBe(false);
    expect(s.clockRunning).toBe(true);
    expect(s.clockStartedAt).not.toBeNull();
  });

  it("Sandbox does not auto-pause while waiting for an answer", () => {
    start({ playMode: "sandbox" }, false);
    ask(def("standard", "small", "radar", "1 mi"));
    const s = useGame.getState();
    expect(s.pendingQuestion).not.toBeNull();
    expect(s.clockRunning).toBe(true);
    expect(s.pausedForQuestion).toBe(false);
    expect(s.pendingPauseAt).toBeNull();
  });

  it("Play mode keeps running for the 10/10/20-minute answer window, then auto-pauses and resumes after the answer", async () => {
    start({ playMode: "play", playRole: "seeker" }, false);
    const before = Date.now();
    ask(def("standard", "small", "radar", "1 mi"));
    let s = useGame.getState();
    expect(s.clockRunning).toBe(true);
    expect(s.pausedForQuestion).toBe(false);
    expect(s.pendingPauseAt).not.toBeNull();
    expect(s.pendingPauseAt! - before).toBeGreaterThanOrEqual(10 * 60_000 - 50);
    expect(s.pendingPauseAt! - before).toBeLessThanOrEqual(10 * 60_000 + 50);
    // Window hasn't expired yet → clock stays running.
    expect(s.checkAnswerWindow()).toBe(false);
    expect(useGame.getState().clockRunning).toBe(true);
    // Simulate the window expiring.
    useGame.setState({ pendingPauseAt: Date.now() - 1000 });
    expect(useGame.getState().checkAnswerWindow()).toBe(true);
    s = useGame.getState();
    expect(s.clockRunning).toBe(false);
    expect(s.pausedForQuestion).toBe(true);
    // Answering resumes the clock and clears the deadline.
    await useGame.getState().answerPending();
    s = useGame.getState();
    expect(s.clockRunning).toBe(true);
    expect(s.pausedForQuestion).toBe(false);
    expect(s.pendingPauseAt).toBeNull();
  });

  it("Play mode freezes late answers at the deadline even if no timer tick ran (phones were off)", async () => {
    start({ playMode: "play", playRole: "seeker" }, false);
    ask(def("standard", "small", "radar", "1 mi"));
    const now = Date.now();
    // Clock started 20 s ago; the 10-minute window deadline was 5 s ago (simulate the
    // interval never firing while both phones were asleep).
    useGame.setState({ elapsedSec: 100, clockStartedAt: now - 20_000, clockRunning: true, pendingPauseAt: now - 5_000 });
    await useGame.getState().answerPending();
    const s = useGame.getState();
    // Time counted up to the deadline only: 100 s + 15 s = 115 s; the 5 s since deadline don't count.
    expect(s.elapsedSec).toBeGreaterThanOrEqual(114);
    expect(s.elapsedSec).toBeLessThanOrEqual(116);
    expect(s.clockRunning).toBe(true);
    expect(s.pendingPauseAt).toBeNull();
    expect(s.clockStartedAt).not.toBeNull();
  });

  it("keeps a manual pause paused after the answer arrives", async () => {
    start({ playMode: "try" }, true);
    useGame.getState().pauseClock();
    expect(useGame.getState().clockRunning).toBe(false);
    ask(def("standard", "small", "radar", "1 mi"));
    expect(useGame.getState().pausedForQuestion).toBe(false);
    await useGame.getState().answerPending();
    const s = useGame.getState();
    expect(s.clockRunning).toBe(false);
    expect(s.pausedForQuestion).toBe(false);
  });

  it("resumes after a Veto as well (spending the Veto card and adding 10 min)", () => {
    start({ playMode: "try", playRole: "hider" }, true);
    useGame.setState({ hand: [{ uid: "v", defId: "power-veto" }] });
    ask(def("standard", "small", "radar", 0));
    expect(useGame.getState().clockRunning).toBe(false);
    expect(useGame.getState().pausedForQuestion).toBe(true);
    expect(useGame.getState().vetoPending()).toBe(true);
    const s = useGame.getState();
    expect(s.pendingQuestion).toBeNull();
    expect(s.pausedForQuestion).toBe(false);
    expect(s.clockRunning).toBe(true);
    expect(s.hand).toHaveLength(0);
    expect(s.elapsedSec).toBeGreaterThanOrEqual(10 * 60);
    expect(s.elapsedSec).toBeLessThanOrEqual(10 * 60 + 2);
  });
});

describe("endgame", () => {
  it("requires the seekers' exact location to be inside the hider's hiding zone, then clears all questions and saves that spot", async () => {
    start({}, false);
    expect(useGame.getState().enterEndgame()).toBe(false); // seekers start outside the hider's 400 m zone
    expect(useGame.getState().phase).toBe("seeking");

    // Ask and answer a question, then leave another pending with draws waiting.
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    const pending = ask(def("standard", "small", "radar", "3 mi"));
    expect(useGame.getState().board!.areaOps!.length).toBeGreaterThan(0);
    expect(useGame.getState().history.length).toBeGreaterThan(0);
    expect(useGame.getState().draws.length).toBeGreaterThan(0);
    expect(useGame.getState().pendingQuestion?.id).toBe(pending.id);

    // Inside the zone, but NOT at the station's coordinate — the exact seekers' point is saved.
    const hider = useGame.getState().hider;
    const exactSeeker = { lat: hider.lat + 0.0012, lng: hider.lng + 0.0007 };
    useGame.getState().setSeeker(exactSeeker);
    expect(useGame.getState().enterEndgame()).toBe(true);
    const s = useGame.getState();
    expect(s.phase).toBe("endgame");
    expect(s.seeker).toEqual(exactSeeker);
    expect(s.endgame).toMatchObject({
      zoneCenter: { lat: hider.lat, lng: hider.lng },
      zoneRadiusM: 400,
      stationId: "node/1",
      seekerAtEntry: exactSeeker,
    });
    // All questions cleared and previous board cuts reset.
    expect(s.history).toEqual([]);
    expect(s.pendingQuestion).toBeNull();
    expect(s.draws).toEqual([]);
    expect(s.selectedDefId).toBeNull();
    expect(s.mapPreview).toBeNull();
    expect(s.lastQuestionAt).toBeNull();
    expect(s.expertAsked).toEqual({});
    expect(s.board!.areaOps).toEqual([]);
    expect(s.board!.remaining).toBe(s.board!.total);
    // Questions remain available during endgame; the hideout is locked and endgame can't restart.
    expect(askBlockReason(s)).toBeNull();
    expect(s.setHider({ lat: STATIONS[1].lat, lng: STATIONS[1].lng })).toBe(false);
    expect(s.enterEndgame()).toBe(false);
    // Asking and answering still updates the board during endgame.
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    const after = useGame.getState();
    expect(after.phase).toBe("endgame");
    expect(after.history).toHaveLength(1);
    expect(after.board!.areaOps!.length).toBeGreaterThan(0);
  });

  it("keeps the current hideout area while the hider moves inside it, even if another station is closer", () => {
    const A: TransitStation = { id: "A", name: "Station A", lat: 37.7749, lng: -122.4194, kind: "subway" };
    const B: TransitStation = { id: "B", name: "Station B", lat: 37.7765, lng: -122.4194, kind: "subway" }; // ~178 m from A
    // Before Start the game the hider can adjust the hideout freely; zone-sticky snapping applies.
    newRound({ hiderStart: { lat: A.lat, lng: A.lng } }, true, [A, B]);
    expect(currentStationOf(useGame.getState())?.id).toBe("A");

    // Inside A's 400 m zone but much closer to B (~22 m): must remain in A's area, not jump.
    const nearBButInsideA = { lat: A.lat + 0.0018, lng: A.lng };
    expect(useGame.getState().setHider(nearBButInsideA)).toBe(true);
    expect(currentStationOf(useGame.getState())?.id).toBe("A");

    // Moving outside A's zone allows the hideout to snap to B.
    expect(useGame.getState().setHider({ lat: A.lat + 0.005, lng: A.lng })).toBe(true);
    expect(currentStationOf(useGame.getState())?.id).toBe("B");

    // An explicit station click can still choose A even inside its own zone.
    expect(useGame.getState().setHider({ lat: A.lat, lng: A.lng }, { stationId: "A" })).toBe(true);
    expect(currentStationOf(useGame.getState())?.id).toBe("A");
  });
});

describe("scoring & leaderboard", () => {
  it("adds clock + curse bonuses + hand time bonuses, with unused Duplicates copying the best time bonus", () => {
    start();
    useGame.getState().pauseClock();
    useGame.setState({
      elapsedSec: 3600,
      bonusMinutes: 30,
      hand: [
        { uid: "a", defId: "time-2" }, // 4 min (small)
        { uid: "b", defId: "time-3" }, // 6 min
        { uid: "c", defId: "power-duplicate" }, // copies 6 → +6
        { uid: "d", defId: "power-veto" },
        { uid: "e", defId: "c-cairn" },
      ],
    });
    useGame.getState().endRound("found");
    const s = useGame.getState();
    expect(s.phase).toBe("ended");
    expect(s.clockRunning).toBe(false);
    expect(s.endModalOpen).toBe(true);
    const r = s.lastResult!;
    expect(r.baseSec).toBe(3600);
    expect(r.curseBonusMin).toBe(30);
    expect(r.cardBonusMin).toBe(16);
    expect(r.totalSec).toBe(3600 + 30 * 60 + 16 * 60);
    expect(s.leaderboard).toHaveLength(1);
    useGame.getState().endRound("gaveup");
    expect(useGame.getState().leaderboard).toHaveLength(1);
  });

  it("ranks rounds and only counts time bonuses still in hand", () => {
    start();
    useGame.getState().pauseClock();
    useGame.setState({ elapsedSec: 600, hand: [{ uid: "a", defId: "time-5" }, { uid: "b", defId: "c-cairn" }] });
    useGame.getState().endRound("found");
    const first = useGame.getState().lastResult!;
    expect(first.cardBonusMin).toBe(12); // time-5 is worth 12 in a small game
    useGame.getState().resetToSetup();
    start();
    useGame.getState().pauseClock();
    useGame.setState({ elapsedSec: 300, hand: [{ uid: "a", defId: "time-5" }, { uid: "b", defId: "c-cairn" }] });
    useGame.getState().discardHandCard("a");
    useGame.getState().endRound("gaveup");
    const second = useGame.getState().lastResult!;
    expect(second.cardBonusMin).toBe(0);
    expect(second.totalSec).toBe(300);
    expect(useGame.getState().leaderboard).toHaveLength(2);
    const sorted = [...useGame.getState().leaderboard].sort((a, b) => b.totalSec - a.totalSec);
    expect(sorted[0].id).toBe(first.id);
    expect(sorted[1].id).toBe(second.id);
  });

  it("getElapsedSec extrapolates a running clock and freezes it once paused", () => {
    const started = Date.now() - 5000;
    const e = getElapsedSec({ elapsedSec: 10, clockRunning: true, clockStartedAt: started });
    expect(e).toBeGreaterThanOrEqual(14.9);
    expect(e).toBeLessThan(15.5);
    expect(getElapsedSec({ elapsedSec: 10, clockRunning: false, clockStartedAt: null })).toBe(10);
  });

  it("ending the round discards pending reward draws", async () => {
    start({}, true);
    await askAndAnswer(def("standard", "small", "radar", "1 mi"));
    expect(useGame.getState().draws).toHaveLength(1);
    useGame.getState().pauseClock();
    useGame.getState().endRound("gaveup");
    const s = useGame.getState();
    expect(s.draws).toHaveLength(0);
    expect(s.phase).toBe("ended");
    expect(s.lastResult?.hand).toHaveLength(0);
  });
});
