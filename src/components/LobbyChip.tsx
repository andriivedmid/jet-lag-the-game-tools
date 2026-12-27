import { Check, Copy, RefreshCw, Users } from "lucide-react";
import { useState } from "react";
import { useGame } from "../store";
import { hostLobby, leaveLobby, lobbyInviteLink, useLobby } from "../lib/lobby";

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
          title="Copy the invite link for the other player"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(lobbyInviteLink(lobby.code!));
              setCopied(true);
              pushToast("success", "Invite link copied", "Send it to the other player — they'll join as the opposite role.");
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
    return (
      <div className={`lobby-chip guest ${lobby.connected ? "connected" : lobby.status === "error" ? "error" : "waiting"}`}>
        <Users size={13} />
        {lobby.connected ? `Lobby ${lobby.code} connected` : lobby.status === "error" ? lobby.error ?? "Lobby error" : `Joining ${lobby.code}…`}
      </div>
    );
  }
  return null;
}
