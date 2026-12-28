import type { GameSize, PlayMode } from "../types";

export const PLAY_MODE_NAMES: Record<PlayMode, string> = {
  play: "Play",
  try: "Try",
  sandbox: "Sandbox",
};

/** Answer window: 10 min (Small/Medium) or 20 min (Large). In Try mode this is the
 * auto-answer penalty added on confirm; in Play mode it's how long the clock keeps
 * running after a question before auto-pausing while waiting for the hider. */
export const ANSWER_WINDOW_MIN: Record<GameSize, number> = { small: 10, medium: 10, large: 20 };
export const TRY_ANSWER_PENALTY_MIN = ANSWER_WINDOW_MIN;

/** Fixed penalty added to the clock when the hider plays Veto or Randomize (Play/Try). */
export const VETO_RANDOMIZE_PENALTY_MIN = 10;
