import { describe, expect, it } from "vitest";
import type { GameConfig, PendingQuestion } from "../types";
import { buildPending, pendingFromReplacement, repeatCountFor } from "./pending";
import { adminDivisionPrompt, findDef, getDefsFor, getPrompt } from "../data/questions";
import { boundsFor, makeCellCenters } from "./geo";
import { askKeyFor } from "../data/questions";

const config: GameConfig = {
  mode: "standard",
  size: "medium",
  units: "imperial",
  center: { lat: 51.5074, lng: -0.1278, label: "London" },
  radiusKm: 10,
  seekerStart: { lat: 51.5074, lng: -0.1278 },
  hiderStart: { lat: 51.52, lng: -0.14 },
  hiderName: "Hider",
  seekerName: "Seekers",
  transitTypes: ["rail", "subway", "tram", "bus", "ferry", "other"],
};

const baseState = {
  config,
  seeker: { lat: 51.52, lng: -0.13 },
  lastQuestionAt: null,
  history: [],
  expertAsked: {},
};

describe("pending question builder", () => {
  it("builds a standard radar question with the current seeker spot and distance label", () => {
    const def = getDefsFor("standard", "medium", "radar").find((d) => d.label === "1 mi")!;
    const pq = buildPending(def, baseState);
    expect(pq.category).toBe("radar");
    expect(pq.at).toEqual(baseState.seeker);
    expect(pq.from).toBeUndefined();
    expect(pq.params.radiusM).toBe(1609.344);
    expect(pq.params.radiusLabel).toBe("1 mi");
    expect(pq.prompt).toBe("Are you within 1 mi of me?");
    expect(pq.repeatCount).toBe(0);
    expect(pq.askKey).toBe(askKeyFor(def, "imperial"));
  });

  it("uses metric labels and distances when the game is metric", () => {
    const def = getDefsFor("standard", "medium", "radar").find((d) => d.label === "1 mi")!;
    const pq = buildPending(def, { ...baseState, config: { ...config, units: "metric" } });
    expect(pq.params.radiusM).toBe(2000);
    expect(pq.params.radiusLabel).toBe("2 km");
    expect(pq.prompt).toBe("Are you within 2 km of me?");
  });

  it("anchors a thermometer question to the last question spot, or the round start", () => {
    const def = getDefsFor("standard", "medium", "thermometer").find((d) => d.label === "3 mi")!;
    const first = buildPending(def, baseState);
    expect(first.from).toEqual(config.seekerStart);
    const last = { lat: 51.6, lng: -0.2 };
    const second = buildPending(def, { ...baseState, lastQuestionAt: last });
    expect(second.from).toEqual(last);
    expect(second.at).toEqual(baseState.seeker);
    expect(second.params.distanceM).toBe(4828.032);
  });

  it("counts standard repeats from answered and vetoed history only", () => {
    const def = getDefsFor("standard", "medium", "radar").find((d) => d.label === "1 mi")!;
    const first = buildPending(def, baseState);
    const key = first.askKey;
    const history = [
      { id: "1", category: "radar" as const, kind: "radar" as const, icon: "x", prompt: "", shortLabel: "", askKey: key, status: "answered" as const, atSec: 1 },
      { id: "2", category: "radar" as const, kind: "radar" as const, icon: "x", prompt: "", shortLabel: "", askKey: key, status: "vetoed" as const, atSec: 2 },
      { id: "3", category: "radar" as const, kind: "radar" as const, icon: "x", prompt: "", shortLabel: "", askKey: key, status: "randomized" as const, atSec: 3 },
      { id: "4", category: "radar" as const, kind: "radar" as const, icon: "x", prompt: "", shortLabel: "", askKey: "other", status: "answered" as const, atSec: 4 },
    ];
    expect(repeatCountFor(history, key)).toBe(2);
    const pq = buildPending(def, { ...baseState, history });
    expect(pq.repeatCount).toBe(2);
  });

  it("expert never prices repeats because the cycle rule handles them", () => {
    const def = getDefsFor("expert", "medium", "radar").find((d) => d.label === "1 mi")!;
    const pq = buildPending(def, { ...baseState, config: { ...config, mode: "expert" } });
    expect(pq.repeatCount).toBe(0);
    expect(pq.mode).toBe("expert");
  });

  it("supports custom radar distances and labels", () => {
    const def = getDefsFor("standard", "medium", "radar").find((d) => d.custom)!;
    const pq = buildPending(def, baseState, { meters: 2500, label: "2.5 km" });
    expect(pq.params.radiusM).toBe(2500);
    expect(pq.params.radiusLabel).toBe("2.5 km");
    expect(pq.prompt).toBe("Are you within 2.5 km of me?");
    expect(pq.askKey).toContain("2500");
  });

  it("builds replacement questions on the original spot and preserves thermometer anchors", () => {
    const thermo = getDefsFor("standard", "medium", "thermometer").find((d) => d.label === "3 mi")!;
    const orig = buildPending(thermo, { ...baseState, lastQuestionAt: config.seekerStart });
    const replacementDef = getDefsFor("standard", "medium", "radar")[3];
    const rep = pendingFromReplacement(orig, replacementDef, baseState);
    expect(rep.at).toEqual(orig.at);
    expect(rep.isReplacement).toBe(true);
    expect(rep.defId).toBe(replacementDef.id);
    const thermo2 = pendingFromReplacement(orig, thermo, baseState);
    expect(thermo2.from).toEqual(config.seekerStart);
  });

  it("builds admin-division and country matching questions with the right prompt and rank", () => {
    const admin2 = getDefsFor("expert", "small", "matching").find((d) => d.label === "2nd admin. division")!;
    expect(admin2.kind).toBe("admin-match");
    const pq = buildPending(admin2, { ...baseState, config: { ...config, mode: "expert" } });
    expect(pq.kind).toBe("admin-match");
    expect(pq.params.adminRank).toBe(2);
    expect(pq.prompt).toBe("Is your 2nd administrative division the same as mine?");
    const country = getDefsFor("expert", "small", "matching").find((d) => d.label === "Foreign country")!;
    expect(buildPending(country, { ...baseState, config: { ...config, mode: "expert" } }).params.adminRank).toBe(0);
    expect(buildPending(country, { ...baseState, config: { ...config, mode: "expert" } }).prompt).toBe("Is your country the same as mine?");
    const stdAdmin3 = getDefsFor("standard", "small", "matching").find((d) => d.label === "3rd admin. division")!;
    expect(stdAdmin3.kind).toBe("admin-match");
    expect(buildPending(stdAdmin3, baseState).params.adminRank).toBe(3);
    expect(buildPending(stdAdmin3, baseState).prompt).toBe("Is your 3rd administrative division the same as mine?");
    // The composer replaces the generic prompt with the seekers' actual division and OSM level.
    expect(adminDivisionPrompt(2, { name: "Suffolk County", level: 6 })).toBe(
      "Is your 2nd administrative division the same as mine — Suffolk County (OSM admin level 6)?",
    );
    expect(adminDivisionPrompt(2, null)).toContain("My 2nd administrative division isn't mapped");
    expect(adminDivisionPrompt(0, null)).toBe("Is your country the same as mine?");
  });

  it("covers category menus by mode and size", () => {
    expect(getDefsFor("standard", "small", "tentacles")).toHaveLength(0);
    expect(getDefsFor("standard", "medium", "tentacles").length).toBe(4);
    expect(getDefsFor("standard", "large", "tentacles").length).toBe(8);
    expect(getDefsFor("standard", "small", "photo").length).toBe(6);
    expect(getDefsFor("standard", "medium", "photo").length).toBe(14);
    expect(getDefsFor("standard", "large", "photo").length).toBe(18);
    expect(getDefsFor("expert", "small", "radar").length).toBe(5);
    expect(getDefsFor("expert", "large", "radar").length).toBe(5);
    expect(getDefsFor("expert", "small", "thermometer").length).toBe(2);
    expect(getDefsFor("expert", "medium", "thermometer").length).toBe(2);
    expect(getDefsFor("expert", "large", "thermometer").length).toBe(2);
    expect(getDefsFor("expert", "medium", "weather").length).toBe(5);
    expect(getDefsFor("expert", "small", "measuring")).toHaveLength(0);
  });

  it("generates readable prompts for every kind", () => {
    const sample = [
      ["standard", "matching", 0],
      ["standard", "measuring", 0],
      ["standard", "thermometer", 1],
      ["standard", "tentacles", 5],
      ["standard", "photo", 0],
      ["expert", "matching", 0],
      ["expert", "weather", 0],
      ["expert", "photo", 0],
    ] as const;
    for (const [mode, cat, i] of sample) {
      const def = getDefsFor(mode, "large", cat)[i];
      expect(def, `${mode} ${cat} ${i}`).toBeDefined();
      const prompt = getPrompt(def, "imperial");
      expect(prompt.length).toBeGreaterThan(8);
      expect(/[?.]$|\)$/.test(prompt)).toBe(true);
    }
    const radar = findDef(getDefsFor("expert", "medium", "radar")[0].id, "expert")!;
    expect(getPrompt(radar, "metric")).toContain("500 m");
  });

  it("grid helper gives the expected cell count", () => {
    const b = boundsFor(config.center, config.radiusKm);
    const { lats, lngs } = makeCellCenters(b, 84);
    expect(lats.length).toBe(84 * 84);
    expect(lngs.length).toBe(84 * 84);
  });
});
