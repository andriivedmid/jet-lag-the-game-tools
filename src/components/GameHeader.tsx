import { useState } from "react";
import {
  Eye,
  Home,
  Pause,
  Play,
  Sparkles,
  Crosshair,
  Zap,
  ChevronDown,
} from "lucide-react";
import { getElapsedSec, useGame } from "../store";
import { formatClock } from "../lib/geo";
import { SIZE_META } from "../lib/geo";
import { useTick } from "../hooks";
import { shortBuildId } from "../lib/appVersion";
import Logo from "./Logo";
import LobbyChip from "./LobbyChip";

export default function GameHeader() {
  const config = useGame((s) => s.config)!;
  const role = useGame((s) => s.role);
  const phase = useGame((s) => s.phase);
  const gameStarted = useGame((s) => s.gameStarted);
  const autoAnswer = useGame((s) => s.autoAnswer);
  const clockRunning = useGame((s) => s.clockRunning);
  const elapsedSec = useGame((s) => s.elapsedSec);
  const clockStartedAt = useGame((s) => s.clockStartedAt);
  const pendingQuestion = useGame((s) => s.pendingQuestion);
  const pausedForQuestion = useGame((s) => s.pausedForQuestion);
  const pendingPauseAt = useGame((s) => s.pendingPauseAt);
  const setRole = useGame((s) => s.setRole);
  const setAutoAnswer = useGame((s) => s.setAutoAnswer);
  const pauseClock = useGame((s) => s.pauseClock);
  const resumeClock = useGame((s) => s.resumeClock);
  const resetToSetup = useGame((s) => s.resetToSetup);
  useTick(500);
  const [menuOpen, setMenuOpen] = useState(false);

  const now = getElapsedSec({ elapsedSec, clockRunning, clockStartedAt });
  const clockActive = phase === "seeking" || phase === "endgame";
  const awaitingStart = phase === "seeking" && !gameStarted;
  const waitingForAnswer = !!pendingQuestion && phase !== "ended";
  const pausedWaiting = waitingForAnswer && pausedForQuestion && !clockRunning;
  const answerWindowLeft = waitingForAnswer && clockRunning && pendingPauseAt ? Math.max(0, Math.ceil((pendingPauseAt - Date.now()) / 1000)) : null;
  const place = config.center.label.split(",")[0];
  const playMode = config.playMode ?? "sandbox";
  const roleLocked = playMode === "play" || playMode === "try";

  const leave = () => {
    setMenuOpen(false);
    if (window.confirm("Leave this round and go back to setup? The current round won't be saved to the leaderboard.")) {
      resetToSetup();
    }
  };

  return (
    <header className="game-header">
      <div className="gh-left">
        <Logo compact />
        <div className="gh-round">
          <span className={`gh-mode-pill ${config.mode}`}>
            {config.mode === "expert" && <Zap size={11} />}
            {config.mode === "expert" ? "EXPERT" : "STANDARD"}
          </span>
          <div className="gh-round-text">
            <strong>{place}</strong>
            <span>
              {playMode === "play" ? "Play" : playMode === "try" ? "Try" : "Sandbox"} · {SIZE_META[config.size].name} game · Round{" "}
              {useGame.getState().roundNumber}
            </span>
          </div>
        </div>
      </div>

      <div className="gh-center">
        <button
          type="button"
          className={`clock-toggle ${clockRunning && clockActive ? "running" : ""}`}
          onClick={() => (clockRunning ? pauseClock() : resumeClock())}
          disabled={!clockActive || pausedWaiting || awaitingStart}
          title={
            awaitingStart
              ? "Waiting for the hider to press Start the game"
              : pausedWaiting
                ? "Clock paused while waiting for the hider's answer"
                : answerWindowLeft !== null
                  ? "Clock runs for the answer window, then pauses if still unanswered"
                  : phase === "moving"
                    ? "Clock paused during Move"
                    : clockRunning
                      ? "Pause clock"
                      : "Resume clock"
          }
          aria-label={clockRunning ? "Pause round clock" : "Resume round clock"}
        >
          {phase === "moving" ? <Pause size={15} /> : clockRunning ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <div className="clock-readout">
          <span className="clock-label">
            {awaitingStart
              ? "WAITING FOR HIDER · START THE GAME"
              : pausedWaiting
                ? "CLOCK PAUSED · WAITING FOR ANSWER"
                : answerWindowLeft !== null
                  ? `ANSWER WINDOW · ${formatClock(answerWindowLeft)}`
                  : phase === "moving"
                    ? "CLOCK PAUSED · MOVE IN PROGRESS"
                    : phase === "ended"
                      ? "ROUND ENDED"
                      : phase === "endgame"
                        ? clockRunning
                          ? "ENDGAME · CLOCK RUNNING"
                          : "ENDGAME · CLOCK PAUSED"
                        : clockRunning
                          ? "ROUND CLOCK"
                          : "CLOCK PAUSED"}
          </span>
          <strong className="mono">{formatClock(awaitingStart ? 0 : now)}</strong>
        </div>
      </div>

      <div className="gh-right">
        <LobbyChip />
        {playMode === "sandbox" && (
          <button
            type="button"
            className={`instant-toggle ${autoAnswer ? "on" : ""}`}
            onClick={() => setAutoAnswer(!autoAnswer)}
            title={autoAnswer ? "Instant answers on: questions auto-answer from the hider's spot" : "Instant answers off: pass & play with Veto / Randomize"}
          >
            <Sparkles size={14} />
            <span className="instant-label">Instant answers</span>
            <span className="switch-ui small" aria-hidden="true" />
          </button>
        )}
        {playMode === "try" && (
          <span className="try-mode-chip" title="Try mode: instant answers on; each answer adds 10/10/20 minutes and moving seekers adds travel time">
            <Sparkles size={13} /> Try · auto answers + travel time
          </span>
        )}
        {roleLocked && (
          <span className={`play-role-chip ${role}`}>
            {role === "seeker" ? <Crosshair size={13} /> : <Eye size={13} />}
            {playMode === "try" ? "Try" : "Play"} · {role === "seeker" ? "Seeker device" : "Hider device"}
          </span>
        )}

        {!roleLocked && (
          <div className="role-switch" role="group" aria-label="Switch view">
            <button type="button" className={role === "seeker" ? "active seeker" : ""} onClick={() => setRole("seeker")}>
              <Crosshair size={15} /> <span>Seeker</span>
            </button>
            <button type="button" className={role === "hider" ? "active hider" : ""} onClick={() => setRole("hider")}>
              <Eye size={15} /> <span>Hider</span>
            </button>
          </div>
        )}
      </div>

      <div className="gh-menu-wrap">
        <button type="button" className="gh-menu-btn" onClick={() => setMenuOpen((o) => !o)} aria-label="Round menu" aria-expanded={menuOpen}>
          <ChevronDown size={17} />
        </button>
        {menuOpen && (
          <>
            <button type="button" className="gh-menu-backdrop" aria-label="Close menu" onClick={() => setMenuOpen(false)} />
            <div className="gh-menu">
              <button type="button" onClick={leave}>
                <Home size={15} /> Back to setup
              </button>
              <p>Current round is saved automatically in this browser, but leaving abandons the run.</p>
              <p className="gh-build">Build {shortBuildId()}</p>
            </div>
          </>
        )}
      </div>
    </header>
  );
}
