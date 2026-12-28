import { useEffect } from "react";
import { LoaderCircle } from "lucide-react";
import { useGame } from "../store";
import { prefetchAdminData } from "../lib/external";
import { ensureLobbyForGame, reconnectLobbyIfNeeded } from "../lib/lobby";
import GameHeader from "./GameHeader";
import HiderPanel from "./HiderPanel";
import MapView from "./MapView";
import SeekerPanel from "./SeekerPanel";
import EndModal from "./EndModal";
import ToastHost from "./ToastHost";

export default function GameScreen() {
  const role = useGame((s) => s.role);
  const busy = useGame((s) => s.busy);
  const board = useGame((s) => s.board);
  const config = useGame((s) => s.config);
  const seeker = useGame((s) => s.seeker);

  // Warm admin lookups in the background as soon as the round starts; results are
  // cached in memory + localStorage so the first admin question is ready instantly.
  useEffect(() => {
    if (!board || !config) return;
    void prefetchAdminData(board.stations, board.bounds, seeker, config.center);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board?.stations, board?.bounds, config?.center.lat, config?.center.lng]);

  // Play mode: auto-pause the clock once a pending question's answer window expires.
  // Also runs immediately when the phone wakes / tab becomes visible again, so a deadline
  // that passed while both phones were off is applied (frozen at the deadline) right away.
  useEffect(() => {
    const tick = () => {
      useGame.getState().checkAnswerWindow();
      reconnectLobbyIfNeeded();
    };
    const onVisible = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") tick();
    };
    tick();
    const id = setInterval(tick, 500);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", tick);
    window.addEventListener("pageshow", tick);
    window.addEventListener("online", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", tick);
      window.removeEventListener("pageshow", tick);
      window.removeEventListener("online", tick);
    };
  }, []);

  // Play and Try are two-device modes: the host device opens (or resumes) the lobby, the
  // guest device joins/resumes the saved lobby code. Survives phones being turned off and
  // the app being reopened.
  useEffect(() => {
    if (!config || !board) return;
    ensureLobbyForGame();
  }, [config, board, role]);

  if (!board) return null;
  return (
    <div className="game-shell">
      <GameHeader />
      <div className="game-body">
        {role === "seeker" ? <SeekerPanel key="seeker" /> : <HiderPanel key="hider" />}
        <div className="map-column">
          <MapView />
          {busy && (
            <div className="busy-overlay" role="status">
              <LoaderCircle size={19} className="spin" />
              <span>{busy}</span>
            </div>
          )}
        </div>
      </div>
      <EndModal />
      <ToastHost />
    </div>
  );
}
