import { Check, Copy, RefreshCw, Users } from "lucide-react";
import { useState } from "react";
import { useGame } from "../store";
import { hostLobby, joinLobby, leaveLobby, useLobby } from "../lib/lobby";

/** Play-mode lobby status: host sees the room code + copy link; guest sees connection state. */
export default function LobbyChip() {
  const config = useGame((s) => s.config);
  const pushToast = useGame((s) => s.pushToast);
  const lobby = useLobby();
  const [copied, setCopied] = useState(false);
  const mode = config?.playMode ?? "sandbox";
  if (mode !== "play" && mode !== "try") return null;

  if (lobby.mode === "host") {
    if (lobby.status === "error") {
      return (
        <div className="lobby-chip error" title={lobby.error ?? "Lobby error"}>
          <button type="button" onClick={() => hostLobby()}>
            <RefreshCw size={13} /> Lobby error · retry
          </button>
          <button type="button" onClick={() => leaveLobby()} aria-label="Close lobby">
            ×
          </button>
        </div>
      );
    }
    if (!lobby.code) return <div className="lobby-chip starting">Starting lobby…</div>;
    return (
      <div className={`lobby-chip ${lobby.connected ? "connected" : "waiting"}`}>
        <button
          type="button"
          className="lobby-copy"
          title="Copy the lobby code for the other player"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(lobby.code!);
              setCopied(true);
              pushToast("success", "Lobby code copied", `Send ${lobby.code} to the other player — they'll enter it in Join a friend's lobby.`);
              setTimeout(() => setCopied(false), 1800);
            } catch {
              pushToast("info", "Lobby code", lobby.code!);
            }
          }}
        >
          <Users size={13} />
          <span>Lobby</span>
          <strong className="mono">{lobby.code}</strong>
          {copied ? <Check size={13} /> : <Copy size={12} />}
        </button>
        <span className="lobby-state">{lobby.connected ? "connected" : "waiting for player…"}</span>
      </div>
    );
  }

  if (lobby.mode === "guest") {
    if (lobby.status === "error" && lobby.code) {
      return (
        <div className="lobby-chip guest error">
          <span>{lobby.error ?? "Lobby disconnected"}</span>
          <button type="button" onClick={() => joinLobby(lobby.code!)}>
            <RefreshCw size={12} /> Retry
          </button>
        </div>
      );
    }
    return (
      <div className={`lobby-chip guest ${lobby.connected ? "connected" : "waiting"}`}>
        <Users size={13} />
        {lobby.connected ? `Lobby ${lobby.code} connected` : `Joining ${lobby.code}…`}
      </div>
    );
  }
  return null;
}
