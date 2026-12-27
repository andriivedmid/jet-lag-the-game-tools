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
    kicker: "Solo practice with the clock",
    blurb: "Same as Play, but instant answers are on and every auto-answered question adds time to the round clock (10 min Small/Medium, 20 min Large). Moving the seekers adds your real travel time from Google Maps or manual entry.",
    points: ["Instant answers ON", "+10 / +10 / +20 min per answer", "Real travel time added when seekers move"],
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
