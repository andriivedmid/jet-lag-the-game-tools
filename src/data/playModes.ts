import type { GameSize, PlayMode } from "../types";

export const PLAY_MODE_META: Record<
  PlayMode,
  { name: string; kicker: string; blurb: string; points: string[] }
> = {
  play: {
    name: "Play",
    kicker: "Real two-device game",
    blurb: "Pick Seeker or Hider. Each side only sees their own view — no instant answers. The hider gets the question with a suggested truthful answer, confirms it, then draws cards; the map cuts automatically once they answer.",
    points: ["Fixed role: Seeker or Hider", "No instant answers", "Lobby code for 2 devices"],
  },
  try: {
    name: "Try",
    kicker: "Two-device practice with the clock",
    blurb: "Still two people with fixed Seeker/Hider devices and a lobby, like Play — but instant answers are on: every auto-answered question adds time to the round clock (10 min Small/Medium, 20 min Large), and moving the seekers adds your real travel time.",
    points: ["Two people · lobby · fixed roles", "Instant answers ON · +10/+10/+20 min", "Real travel time added when seekers move"],
  },
  sandbox: {
    name: "Sandbox",
    kicker: "What it is now",
    blurb: "The original free-form companion: switch between Seeker and Hider whenever you like and toggle instant answers on or off with no clock penalties.",
    points: ["Switch Seeker/Hider freely", "Instant answers toggle", "No travel or answer penalties"],
  },
};

/** Minutes added to the round clock for each auto-answered question in Try mode. */
export const TRY_ANSWER_PENALTY_MIN: Record<GameSize, number> = { small: 10, medium: 10, large: 20 };
