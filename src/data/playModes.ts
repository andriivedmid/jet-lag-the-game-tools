import type { GameSize, PlayMode } from "../types";

export const PLAY_MODE_NAMES: Record<PlayMode, string> = {
  play: "Play",
  try: "Try",
  sandbox: "Sandbox",
};

/** Minutes added to the round clock for each auto-answered question in Try mode. */
export const TRY_ANSWER_PENALTY_MIN: Record<GameSize, number> = { small: 10, medium: 10, large: 20 };
