import { useEffect } from "react";
import { LoaderCircle } from "lucide-react";
import { useGame } from "../store";
import { prefetchAdminData } from "../lib/external";
import { hostLobby, useLobby } from "../lib/lobby";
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
  useEffect(() => {
    const tick = () => {
      useGame.getState().checkAnswerWindow();
    };
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, []);

  // Play and Try are two-device modes: the device whose role matches the chosen role hosts
  // the lobby; the guest joins from the invite link and gets the opposite role automatically.
  useEffect(() => {
    if (!config || !board) return;
    const mode = config.playMode ?? "sandbox";
    if (mode !== "play" && mode !== "try") return;
    const hostRole = config.playRole ?? "seeker";
    if (role !== hostRole) return;
    const lobby = useLobby.getState();
    if (lobby.mode === "host" || lobby.mode === "guest") return;
    hostLobby();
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
