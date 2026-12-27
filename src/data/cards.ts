import type { CardDef, GameSize, Mode } from "../types";
import { seededRandom, shuffle } from "../lib/geo";

const timeCard = (
  id: string,
  values: [number, number, number],
  deck: CardDef["deck"],
  count: number,
): CardDef => ({
  id,
  kind: "time",
  title: "Time Bonus",
  text: "Worth +{0} minutes if this card is still in your hand when the round ends.",
  values,
  minutes: values,
  count,
  deck,
  icon: "⏱️",
});

const baseCurses: CardDef[] = [
  {
    id: "c-bridge-troll",
    kind: "curse",
    title: "Curse of the Bridge Troll",
    icon: "🌉",
    text: "The seekers must ask their next question from under a bridge.",
    values: [[1, 5, 30]],
    count: 1,
    deck: "base",
    cost: { kind: "manual", text: "Seekers must be at least {0} mi away from the hider." },
    costText: "Seekers must be at least {0} mi away from the hider.",
    costValues: [1, 5, 30],
    curse: { duration: "cleared", block: "questions" },
  },
  {
    id: "c-cairn",
    kind: "curse",
    title: "Curse of the Cairn",
    icon: "🪨",
    text: "Build a freestanding rock tower. The seekers must build one at least as tall before asking another question.",
    count: 1,
    deck: "base",
    cost: { kind: "manual", text: "Build a rock tower first." },
    curse: { duration: "cleared", block: "questions" },
  },
  {
    id: "c-distant-cuisine",
    kind: "curse",
    title: "Curse of the Distant Cuisine",
    icon: "🍜",
    text: "Name a cuisine served at a restaurant in your zone. The seekers must eat food from a country at least as far away before asking again.",
    count: 1,
    deck: "base",
    cost: { kind: "manual", text: "You must be at the restaurant." },
    curse: { duration: "cleared", block: "questions" },
  },
  {
    id: "c-drained-brain",
    kind: "curse",
    title: "Curse of the Drained Brain",
    icon: "🧠",
    text: "Choose a category. The seekers cannot ask questions from it for the rest of the round.",
    count: 1,
    deck: "both",
    cost: { kind: "discard-hand" },
    curse: { duration: "rest", block: "none", special: "drained-brain" },
  },
  {
    id: "c-egg-partner",
    kind: "curse",
    title: "Curse of the Egg Partner",
    icon: "🥚",
    text: "The seekers must carry a real egg as a team member. If it cracks or is abandoned before you're found, gain +{0} minutes. Can't be cast in the endgame.",
    values: [[30, 45, 60]],
    count: 1,
    deck: "both",
    cost: { kind: "discard", n: 2 },
    curse: { duration: "cleared", block: "questions", bonus: [30, 45, 60], bonusLabel: "Egg cracked or abandoned", notEndgame: true },
  },
  {
    id: "c-endless-tumble",
    kind: "curse",
    title: "Curse of the Endless Tumble",
    icon: "🎲",
    text: "Seekers must roll a die 100 ft and land a 5 or 6 before the next question. If a die hits someone, gain +{0} minutes.",
    values: [[10, 20, 30]],
    count: 1,
    deck: "base",
    cost: { kind: "roll", safe: "high" },
    costText: "Roll a die first. A 5 or 6: no effect.",
    curse: { duration: "cleared", block: "questions", bonus: [10, 20, 30], bonusLabel: "Die hit someone" },
  },
  {
    id: "c-gamblers-feet",
    kind: "curse",
    title: "Curse of the Gambler's Feet",
    icon: "👟",
    text: "For the next {0} minutes, seekers roll a die before moving and may only take that many steps.",
    values: [[20, 40, 60]],
    count: 1,
    deck: "base",
    cost: { kind: "roll", safe: "even" },
    costText: "Roll a die first. An even number: no effect.",
    curse: { duration: "timed", minutes: [20, 40, 60], block: "none" },
  },
  {
    id: "c-hidden-hangman",
    kind: "curse",
    title: "Curse of the Hidden Hangman",
    icon: "🔤",
    text: "Before the next question or transit ride, seekers must beat you at hangman. Clears after {0} losses plus 10 minutes.",
    values: [[1, 2, 3]],
    count: 1,
    deck: "both",
    cost: { kind: "discard", n: 2 },
    curse: { duration: "cleared", block: "both" },
  },
  {
    id: "c-impressionable-consumer",
    kind: "curse",
    title: "Curse of the Impressionable Consumer",
    icon: "🛍️",
    text: "Seekers must enter a place or buy a product they saw advertised in the real world (100+ ft away) before asking again. Their next question is free.",
    count: 1,
    deck: "base",
    cost: { kind: "free-question" },
    curse: { duration: "cleared", block: "questions", special: "free-question" },
  },
  {
    id: "c-jammed-door",
    kind: "curse",
    title: "Curse of the Jammed Door",
    icon: "🚪",
    text: "For the next {0} minutes, seekers must roll 7+ on two dice to pass through any doorway. Retry the same door after {1} minutes.",
    values: [[0.5, 1, 3]],
    cost: { kind: "discard", n: 2 },
    count: 1,
    deck: "both",
    curse: { duration: "timed", minutes: [30, 60, 180], block: "none" },
  },
  {
    id: "c-labyrinth",
    kind: "curse",
    title: "Curse of the Labyrinth",
    icon: "🌀",
    text: "Spend up to {0} minutes drawing a solvable maze and send it over. The seekers must solve it before asking again.",
    values: [[10, 20, 30]],
    count: 1,
    deck: "base",
    cost: { kind: "manual", text: "Draw a solvable maze." },
    curse: { duration: "cleared", block: "questions" },
  },
  {
    id: "c-lemon-phylactery",
    kind: "curse",
    title: "Curse of the Lemon Phylactery",
    icon: "🍋",
    text: "Each seeker must fasten a real lemon to their outermost clothes or skin. If one falls off before you're found, gain +{0} minutes. Not in the endgame.",
    values: [[30, 45, 60]],
    count: 1,
    deck: "base",
    cost: { kind: "discard-kind", cardKind: "powerup" },
    costText: "Discard a power-up.",
    curse: { duration: "cleared", block: "questions", bonus: [30, 45, 60], bonusLabel: "A lemon fell off", notEndgame: true },
  },
  {
    id: "c-luxury-car",
    kind: "curse",
    title: "Curse of the Luxury Car",
    icon: "🚗",
    text: "Photograph a car. The seekers must photograph a car with a higher MSRP before asking another question.",
    count: 1,
    deck: "base",
    cost: { kind: "manual", text: "Send a photo of a car." },
    curse: { duration: "cleared", block: "questions" },
  },
  {
    id: "c-mediocre-travel-agent",
    kind: "curse",
    title: "Curse of the Mediocre Travel Agent",
    icon: "🧳",
    text: "Send the seekers on a mini-vacation within {0} mi: stay {1} minutes, send three photos, bring back a souvenir. Lost souvenir: +{2} minutes.",
    values: [[0.25, 0.25, 0.5]],
    count: 1,
    deck: "base",
    cost: { kind: "manual", text: "The destination must be farther from you than the seekers currently are." },
    costText: "The destination must be farther from you than the seekers currently are.",
    curse: { duration: "cleared", block: "questions", bonus: [30, 45, 60], bonusLabel: "Souvenir lost" },
  },
  {
    id: "c-overflowing-chalice",
    kind: "curse",
    title: "Curse of the Overflowing Chalice",
    icon: "🏆",
    text: "For the next three questions, draw one extra card from the hider deck (keep the same number).",
    count: 1,
    deck: "both",
    cost: { kind: "discard", n: 1 },
    curse: { duration: "none", block: "none", special: "overflowing-chalice" },
  },
  {
    id: "c-ransom-note",
    kind: "curse",
    title: "Curse of the Ransom Note",
    icon: "✂️",
    text: "The seekers' next question must be a cut-out ransom note of five or more words.",
    count: 1,
    deck: "base",
    cost: { kind: "manual", text: "Spell \"ransom note\" as a ransom note." },
    curse: { duration: "cleared", block: "questions" },
  },
  {
    id: "c-right-turn",
    kind: "curse",
    title: "Curse of the Right Turn",
    icon: "➡️",
    text: "For the next {0} minutes, seekers may only turn right at street intersections.",
    values: [[20, 40, 60]],
    count: 1,
    deck: "both",
    cost: { kind: "discard", n: 1 },
    curse: { duration: "timed", minutes: [20, 40, 60], block: "none" },
  },
  {
    id: "c-spotty-memory",
    kind: "curse",
    title: "Curse of the Spotty Memory",
    icon: "💭",
    text: "A random question category is disabled. After every question, reroll which category is disabled. Lasts the rest of the round.",
    count: 1,
    deck: "both",
    cost: { kind: "discard-kind", cardKind: "time" },
    costText: "Discard a time bonus.",
    curse: { duration: "rest", block: "none", special: "spotty-memory" },
  },
  {
    id: "c-bird-guide",
    kind: "curse",
    title: "Curse of the Bird Guide",
    icon: "🐦",
    text: "Film a bird for up to {0} minutes. The seekers must film a bird for at least as long before asking again.",
    values: [[5, 10, 15]],
    count: 1,
    deck: "base",
    cost: { kind: "manual", text: "Film a bird first." },
    curse: { duration: "cleared", block: "questions" },
  },
  {
    id: "c-unguided-tourist",
    kind: "curse",
    title: "Curse of the Unguided Tourist",
    icon: "🧭",
    text: "Seekers must be outside, find a Street View spot within 500 ft, and reach it before asking another question or boarding transit.",
    count: 1,
    deck: "both",
    cost: { kind: "manual", text: "Seekers must be outside." },
    curse: { duration: "cleared", block: "both" },
  },
  {
    id: "c-u-turn",
    kind: "curse",
    title: "Curse of the U-Turn",
    icon: "↩️",
    text: "The seekers must get off at the next station and cannot board transit again until they've turned back.",
    count: 1,
    deck: "both",
    cost: { kind: "manual", text: "Seekers are heading the wrong way." },
    curse: { duration: "cleared", block: "transit" },
  },
  {
    id: "c-urban-explorer",
    kind: "curse",
    title: "Curse of the Urban Explorer",
    icon: "🏙️",
    text: "For the rest of the round, seekers cannot ask questions while on transit or inside a station.",
    count: 1,
    deck: "base",
    cost: { kind: "discard", n: 2 },
    curse: { duration: "rest", block: "none", special: "urban-explorer" },
  },
  {
    id: "c-water-weight",
    kind: "curse",
    title: "Curse of the Water Weight",
    icon: "🪣",
    text: "Each seeker must carry 2 liters of liquid (collected near water) for the rest of the round. If lost before you're found, gain +{0} minutes.",
    values: [[30, 30, 60]],
    count: 1,
    deck: "base",
    cost: { kind: "manual", text: "Seekers are within 1,000 ft of water." },
    curse: { duration: "cleared", block: "questions", bonus: [30, 30, 60], bonusLabel: "Liquid lost" },
  },
  {
    id: "c-zoologist",
    kind: "curse",
    title: "Curse of the Zoologist",
    icon: "🦊",
    text: "Photograph an animal. The seekers must photograph a wild animal of the same class before asking again.",
    count: 1,
    deck: "base",
    cost: { kind: "manual", text: "Send a photo of an animal." },
    curse: { duration: "cleared", block: "questions" },
  },
];

const expertCurses: CardDef[] = [
  {
    id: "x-pocketwatch",
    kind: "curse",
    title: "Curse of the Pocketwatch",
    icon: "⏱️",
    text: "For the rest of the round, you may keep as many time bonuses as you like from any draw — keeping several time bonuses counts as one card kept. Reduce your hand size by 1.",
    count: 1,
    deck: "expert",
    cost: { kind: "reduce-hand", by: 1 },
    costText: "Reduce your hand size by 1.",
    curse: { duration: "rest", block: "none", special: "pocketwatch" },
  },
  {
    id: "x-sandman",
    kind: "curse",
    title: "Curse of the Sandman",
    icon: "😴",
    text: "Discard everything in your hand other than time bonuses. Remove every non-time-bonus card from the deck for the rest of the round.",
    count: 1,
    deck: "expert",
    cost: { kind: "discard-non-time" },
    costText: "Discard everything in your hand other than time bonuses.",
    curse: { duration: "rest", block: "none", special: "sandman" },
  },
];

export const CARD_DEFS: CardDef[] = [
  timeCard("time-1", [2, 3, 5], "base", 25),
  timeCard("time-2", [4, 6, 10], "both", 15),
  timeCard("time-3", [6, 9, 15], "both", 10),
  timeCard("time-4", [8, 12, 20], "both", 3),
  timeCard("time-5", [12, 18, 30], "both", 2),
  {
    id: "power-veto",
    kind: "powerup",
    title: "Veto Question",
    icon: "🚫",
    text: "Play instead of answering a question. No answer, no reward — the question still counts as asked.",
    count: 4,
    deck: "both",
    power: "veto",
  },
  {
    id: "power-randomize",
    kind: "powerup",
    title: "Randomize Question",
    icon: "🔀",
    text: "Play instead of answering. A random unasked question from the same category replaces the current one; you answer that instead.",
    count: 4,
    deck: "both",
    power: "randomize",
  },
  {
    id: "power-discard1",
    kind: "powerup",
    title: "Discard 1, Draw 2",
    icon: "♻️",
    text: "Discard one other card from your hand, then draw and keep two cards from the deck.",
    count: 4,
    deck: "both",
    power: "discard-draw",
    powerDraw: { discard: 1, draw: 2 },
  },
  {
    id: "power-discard2",
    kind: "powerup",
    title: "Discard 2, Draw 3",
    icon: "🔄",
    text: "Discard two other cards from your hand, then draw and keep three cards from the deck.",
    count: 4,
    deck: "both",
    power: "discard-draw",
    powerDraw: { discard: 2, draw: 3 },
  },
  {
    id: "power-expand",
    kind: "powerup",
    title: "Draw 1, Expand Hand",
    icon: "🎒",
    text: "Draw one card from the deck. For the rest of the round, your hand limit increases by 1.",
    count: 2,
    deck: "both",
    power: "expand",
  },
  {
    id: "power-duplicate",
    kind: "powerup",
    title: "Duplicate",
    icon: "👯",
    text: "Play this as a copy of another card in your hand. At the end of the round, an unused Duplicate copies the highest time bonus in your hand.",
    count: 2,
    deck: "both",
    power: "duplicate",
  },
  {
    id: "power-move",
    kind: "powerup",
    title: "Move",
    icon: "🚚",
    text: "Discard your hand and reveal your transit station. You get {0} minutes to reach a new hiding zone while the seekers are frozen. Can't be played in the endgame.",
    values: [[10, 20, 60]],
    count: 1,
    deck: "both",
    power: "move",
  },
  ...baseCurses,
  ...expertCurses,
];

export const CARD_BY_ID: Record<string, CardDef> = Object.fromEntries(CARD_DEFS.map((c) => [c.id, c]));

export function getCard(id: string): CardDef {
  return CARD_BY_ID[id] ?? CARD_BY_ID["time-1"];
}

export function sized(text: string, values: Array<number | [number, number, number]> | undefined, size: GameSize): string {
  if (!values) return text.replace(/\{\d+\}/g, "");
  return text.replace(/\{(\d+)\}/g, (_, i) => {
    const v = values[Number(i)];
    if (v === undefined) return "";
    if (Array.isArray(v)) return String(v[{ small: 0, medium: 1, large: 2 }[size]]);
    return String(v);
  });
}

export function cardText(def: CardDef, size: GameSize): string {
  if (def.kind === "time") return `+${def.minutes![{ small: 0, medium: 1, large: 2 }[size]]} minutes if it is in your hand when the round ends.`;
  if (def.curse) {
    const vals = def.values as Array<[number, number, number]> | undefined;
    return sized(def.text, vals, size);
  }
  return sized(def.text, def.values, size);
}

export function cardCostText(def: CardDef, size: GameSize): string | null {
  if (def.kind !== "curse") return null;
  const idx = { small: 0, medium: 1, large: 2 }[size];
  if (def.costText) {
    return def.costText.replace(/\{(\d+)\}/g, (_, i) => {
      if (i === "0" && def.costValues) return String(def.costValues[idx]);
      return "";
    });
  }
  switch (def.cost?.kind) {
    case "discard":
      return `Discard ${def.cost.n} other card${def.cost.n > 1 ? "s" : ""}.`;
    case "discard-hand":
      return "Discard your whole hand.";
    case "discard-kind":
      return def.cost.cardKind === "time" ? "Discard a time bonus." : "Discard a power-up.";
    case "discard-non-time":
      return "Discard all non-time-bonus cards in your hand.";
    case "roll":
      return def.cost.safe === "even" ? "Roll a die: even = no effect." : "Roll a die: 5 or 6 = no effect.";
    case "free-question":
      return "The seekers' next question is free.";
    case "manual":
      return def.cost.text;
    case "reduce-hand":
      return `Reduce your hand size by ${def.cost.by}.`;
    default:
      return null;
  }
}

export function cardKindLabel(def: CardDef): string {
  if (def.kind === "time") return "Time bonus";
  if (def.kind === "powerup") return "Power-up";
  return "Curse";
}

export function minutesValue(def: CardDef, size: GameSize): number {
  if (!def.minutes) return 0;
  return def.minutes[{ small: 0, medium: 1, large: 2 }[size]];
}

/** Shared end-of-round time-bonus math so the hand, end screen and score always agree. */
export function timeBonusSummary(
  hand: Array<{ defId: string }>,
  size: GameSize,
): { timeCardMin: number; maxTimeCardMin: number; duplicateCount: number; duplicateBonusMin: number; totalMin: number } {
  let timeCardMin = 0;
  let maxTimeCardMin = 0;
  let duplicateCount = 0;
  for (const c of hand) {
    const def = getCard(c.defId);
    if (def.kind === "time") {
      const m = minutesValue(def, size);
      timeCardMin += m;
      maxTimeCardMin = Math.max(maxTimeCardMin, m);
    } else if (def.kind === "powerup" && def.power === "duplicate") {
      duplicateCount++;
    }
  }
  // Each unused Duplicate copies the highest time bonus in hand at the end of the round.
  const duplicateBonusMin = duplicateCount * maxTimeCardMin;
  return { timeCardMin, maxTimeCardMin, duplicateCount, duplicateBonusMin, totalMin: timeCardMin + duplicateBonusMin };
}

export function sizedAt(def: CardDef, value: [number, number, number] | undefined, size: GameSize, fallback = 0): number {
  if (!value) return fallback;
  return value[{ small: 0, medium: 1, large: 2 }[size]];
}

/** Build a shuffled deck for a mode. Expert puts one starting Veto into the hider's hand. */
export function buildDeck(mode: Mode, seed = Math.floor(Math.random() * 2 ** 31)): { deck: string[]; startingVeto: boolean } {
  const list: string[] = [];
  const add = (id: string, count: number) => {
    for (let i = 0; i < count; i++) list.push(id);
  };
  if (mode === "standard") {
    add("time-1", 25);
    add("time-2", 15);
    add("time-3", 10);
    add("time-4", 3);
    add("time-5", 2);
    add("power-veto", 4);
    add("power-randomize", 4);
    add("power-discard1", 4);
    add("power-discard2", 4);
    add("power-expand", 2);
    add("power-duplicate", 2);
    add("power-move", 1);
    for (const c of baseCurses) if (c.deck !== "expert") add(c.id, 1);
    return { deck: shuffle(list, seededRandom(seed)), startingVeto: false };
  }
  // Expert Mode: 50-card reconstructed deck. One Veto starts in hand, 49 in the deck.
  add("time-2", 10);
  add("time-3", 6);
  add("time-4", 3);
  add("time-5", 2);
  add("power-veto", 3);
  add("power-randomize", 3);
  add("power-discard1", 3);
  add("power-discard2", 3);
  add("power-expand", 2);
  add("power-duplicate", 2);
  add("power-move", 1);
  for (const c of baseCurses) if (c.deck === "both" && c.id !== "c-impressionable-consumer") add(c.id, 1);
  for (const c of expertCurses) add(c.id, 1);
  return { deck: shuffle(list, seededRandom(seed)), startingVeto: true };
}

export function baseDeckSummary(mode: Mode): { total: number; time: number; powerups: number; curses: number } {
  const built = buildDeck(mode, 1);
  let time = 0;
  let powerups = 0;
  let curses = 0;
  for (const id of built.deck) {
    const k = getCard(id).kind;
    if (k === "time") time++;
    else if (k === "powerup") powerups++;
    else curses++;
  }
  if (built.startingVeto) powerups++;
  return { total: time + powerups + curses, time, powerups, curses };
}
