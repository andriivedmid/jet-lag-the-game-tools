import { describe, expect, it } from "vitest";
import { baseDeckSummary, buildDeck, CARD_BY_ID, getCard, timeBonusSummary } from "./cards";

describe("card deck", () => {
  it("has a complete 100-card standard deck: 55 time, 21 powerups, 24 curses", () => {
    const summary = baseDeckSummary("standard");
    expect(summary).toEqual({ total: 100, time: 55, powerups: 21, curses: 24 });
    const { deck, startingVeto } = buildDeck("standard", 42);
    expect(startingVeto).toBe(false);
    expect(deck).toHaveLength(100);
    const curseIds = deck.filter((id) => getCard(id).kind === "curse");
    expect(new Set(curseIds).size).toBe(24);
    const timeCounts: Record<string, number> = {};
    for (const id of deck) {
      const def = getCard(id);
      if (def.kind === "time") timeCounts[id] = (timeCounts[id] ?? 0) + 1;
    }
    expect(timeCounts["time-1"]).toBe(25);
    expect(timeCounts["time-2"]).toBe(15);
    expect(timeCounts["time-3"]).toBe(10);
    expect(timeCounts["time-4"]).toBe(3);
    expect(timeCounts["time-5"]).toBe(2);
  });

  it("has a 50-card Expert deck with one Veto dealt into the hider's hand", () => {
    const summary = baseDeckSummary("expert");
    expect(summary).toEqual({ total: 50, time: 21, powerups: 18, curses: 11 });
    const { deck, startingVeto } = buildDeck("expert", 7);
    expect(startingVeto).toBe(true);
    expect(deck).toHaveLength(49);
    const ids = new Set(deck);
    expect(ids.has("x-pocketwatch")).toBe(true);
    expect(ids.has("x-sandman")).toBe(true);
    expect(ids.has("time-1")).toBe(false);
    expect(ids.has("power-move")).toBe(true);
    expect(deck.filter((id) => id === "power-veto")).toHaveLength(3);
  });

  it("shuffles deterministically for a seed but differently across seeds", () => {
    const a = buildDeck("standard", 123).deck;
    const b = buildDeck("standard", 123).deck;
    const c = buildDeck("standard", 124).deck;
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it("sums time bonuses in hand including unused Duplicates copying the best time card", () => {
    const hand = [
      { defId: "time-2" }, // small: 4 min
      { defId: "time-3" }, // small: 6 min
      { defId: "power-duplicate" },
      { defId: "power-duplicate" },
      { defId: "power-veto" },
    ];
    expect(timeBonusSummary(hand, "small")).toEqual({
      timeCardMin: 10,
      maxTimeCardMin: 6,
      duplicateCount: 2,
      duplicateBonusMin: 12,
      totalMin: 22,
    });
    // Large values: time-2 = 10, time-3 = 15 → duplicate copies +15.
    expect(timeBonusSummary(hand, "large").totalMin).toBe(10 + 15 + 15 + 15);
    // A Duplicate with no time card in hand adds nothing.
    expect(timeBonusSummary([{ defId: "power-duplicate" }], "medium").totalMin).toBe(0);
  });

  it("keeps all Expert curses blocking or rest-of-round effects valid", () => {
    for (const def of Object.values(CARD_BY_ID)) {
      if (def.kind === "curse") {
        expect(def.curse).toBeDefined();
        expect(def.cost).toBeDefined();
        expect(["none", "questions", "transit", "both"]).toContain(def.curse!.block);
      }
    }
  });
});
