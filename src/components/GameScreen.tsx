import { LoaderCircle } from "lucide-react";
import { useGame } from "../store";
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
