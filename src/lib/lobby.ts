import { create } from "zustand";
import Peer, { type DataConnection } from "peerjs";
import { useGame } from "../store";
import type { GameStore } from "../store";
import type { Role } from "../types";

/**
 * Peer-to-peer Play lobby: the host starts a Play round, opens a room code and shares the
 * invite link; the other player joins from their own browser/device as the opposite role.
 * Both stores stay in sync over a PeerJS WebRTC data channel (public PeerJS signalling).
 */

type LobbyMode = "host" | "guest";

interface LobbyState {
  mode: LobbyMode | null;
  code: string | null;
  status: "idle" | "starting" | "waiting" | "joining" | "connected" | "error";
  connected: boolean;
  error: string | null;
}

export const useLobby = create<LobbyState>(() => ({
  mode: null,
  code: null,
  status: "idle",
  connected: false,
  error: null,
}));

const PEER_PREFIX = "hsc-play-v1-";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

let peer: Peer | null = null;
let connections: DataConnection[] = [];
let applyingRemote = false;
let sendTimer: ReturnType<typeof setTimeout> | null = null;
let lastSent = "";

type SharedState = Pick<
  GameStore,
  | "screen"
  | "config"
  | "phase"
  | "endgame"
  | "board"
  | "seeker"
  | "hider"
  | "lastQuestionAt"
  | "pendingQuestion"
  | "moveFromStationId"
  | "draws"
  | "deck"
  | "hand"
  | "discard"
  | "activeCurses"
  | "flags"
  | "bonusMinutes"
  | "elapsedSec"
  | "clockRunning"
  | "clockStartedAt"
  | "history"
  | "expertAsked"
  | "leaderboard"
  | "roundNumber"
  | "lastResult"
  | "endModalOpen"
>;

const SHARED_KEYS: Array<keyof SharedState> = [
  "screen",
  "config",
  "phase",
  "endgame",
  "board",
  "seeker",
  "hider",
  "lastQuestionAt",
  "pendingQuestion",
  "moveFromStationId",
  "draws",
  "deck",
  "hand",
  "discard",
  "activeCurses",
  "flags",
  "bonusMinutes",
  "elapsedSec",
  "clockRunning",
  "clockStartedAt",
  "history",
  "expertAsked",
  "leaderboard",
  "roundNumber",
  "lastResult",
  "endModalOpen",
];

function sharedSnapshot(): SharedState {
  const s = useGame.getState();
  const out = {} as Record<string, unknown>;
  for (const key of SHARED_KEYS) out[key] = s[key];
  return out as unknown as SharedState;
}

function makeCode(): string {
  let code = "";
  for (let i = 0; i < 5; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  return code;
}

function resetLobby(error: string | null = null): void {
  for (const c of connections) {
    try {
      c.close();
    } catch {
      // ignore
    }
  }
  connections = [];
  if (peer) {
    try {
      peer.destroy();
    } catch {
      // ignore
    }
    peer = null;
  }
  if (sendTimer) {
    clearTimeout(sendTimer);
    sendTimer = null;
  }
  lastSent = "";
  useLobby.setState({
    mode: null,
    code: null,
    status: error ? "error" : "idle",
    connected: false,
    error,
  });
}

function broadcastShared(force = false): void {
  const lobby = useLobby.getState();
  if (!lobby.mode || !peer) return;
  const open = connections.filter((c) => c.open);
  if (!open.length) return;
  const snap = sharedSnapshot();
  const json = JSON.stringify(snap);
  if (!force && json === lastSent) return;
  lastSent = json;
  for (const c of open) {
    try {
      c.send({ type: "state", state: snap });
    } catch {
      // Delivered again on the next change/reconnect if the channel is unavailable.
    }
  }
}

function scheduleBroadcast(): void {
  if (sendTimer) return;
  sendTimer = setTimeout(() => {
    sendTimer = null;
    broadcastShared();
  }, 40);
}

function applyRemoteState(remote: Partial<SharedState>): void {
  const local = useGame.getState();
  // Role and transient UI state are per-device; everything else follows the shared room.
  const localOnly = {
    role: local.role,
    busy: null,
    pickMode: null,
    mapPreview: null,
    selectedDefId: null,
    selectedCategory: null,
    customDistance: local.customDistance,
    toasts: local.toasts,
  };
  applyingRemote = true;
  try {
    useGame.setState({ ...remote, ...localOnly } as Partial<GameStore>);
  } finally {
    applyingRemote = false;
  }
}

function attachConnection(conn: DataConnection, isHost: boolean): void {
  conn.on("open", () => {
    if (!connections.includes(conn)) connections.push(conn);
    if (isHost) {
      useLobby.setState({ status: "connected", connected: true, error: null });
      lastSent = "";
      broadcastShared(true);
    } else {
      useLobby.setState({ status: "connected", connected: true, error: null });
    }
  });
  conn.on("data", (raw: unknown) => {
    const msg = raw as { type?: string; state?: SharedState } | null;
    if (!msg || msg.type !== "state" || !msg.state) return;
    if (!isHost) {
      // Guest joins the host's game as the opposite side. Only the host's chosen role is in
      // config.playRole; the guest's local role is not synced back.
      const hostRole: Role = msg.state.config?.playRole === "hider" ? "hider" : "seeker";
      const guestRole: Role = hostRole === "seeker" ? "hider" : "seeker";
      applyingRemote = true;
      try {
        useGame.setState({
          ...msg.state,
          role: guestRole,
          autoAnswer: msg.state.config?.playMode === "try",
          busy: null,
          pickMode: null,
          mapPreview: null,
          selectedDefId: null,
          selectedCategory: null,
          toasts: useGame.getState().toasts,
        } as Partial<GameStore>);
      } finally {
        applyingRemote = false;
      }
      lastSent = JSON.stringify(msg.state);
      // Clean the invite parameter so returning to setup later doesn't auto-rejoin the old room.
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.has("lobby")) {
          url.searchParams.delete("lobby");
          window.history.replaceState({}, "", url.toString());
        }
      } catch {
        // ignore
      }
    } else {
      applyRemoteState(msg.state);
    }
  });
  conn.on("close", () => {
    connections = connections.filter((c) => c !== conn);
    if (useLobby.getState().mode === "host" && !connections.some((c) => c.open)) {
      useLobby.setState({ status: "waiting", connected: false });
    } else if (useLobby.getState().mode === "guest") {
      useLobby.setState({ status: "error", connected: false, error: "Host disconnected from the lobby." });
    }
  });
  conn.on("error", () => {
    // The close handler updates the visible state.
  });
}

/** Host a Play round: creates a room code and waits for the other device to join. */
export function hostLobby(): void {
  const current = useLobby.getState();
  if (current.mode === "host" && peer && !peer.destroyed) return;
  resetLobby();
  const code = makeCode();
  useLobby.setState({ mode: "host", code, status: "starting", connected: false, error: null });
  const roomPeer = new Peer(`${PEER_PREFIX}${code}`);
  peer = roomPeer;
  roomPeer.on("open", () => {
    useLobby.setState({ status: "waiting" });
  });
  roomPeer.on("connection", (conn) => {
    attachConnection(conn, true);
  });
  roomPeer.on("error", (err) => {
    if (useLobby.getState().mode !== "host") return;
    const type = (err as { type?: string }).type;
    if (type === "unavailable-id" && useLobby.getState().status === "starting") {
      // Extremely unlikely code collision — try another code once.
      resetLobby();
      hostLobby();
      return;
    }
    useLobby.setState({
      status: "error",
      connected: false,
      error: type === "peer-unavailable" ? "Lobby service unavailable." : `Lobby error: ${type ?? err.message ?? "connection failed"}`,
    });
  });
  roomPeer.on("disconnected", () => {
    if (useLobby.getState().mode === "host" && !roomPeer.destroyed) {
      try {
        roomPeer.reconnect();
      } catch {
        // ignore
      }
    }
  });
}

/** Join a friend's Play lobby by room code (the host must already have started the round). */
export function joinLobby(rawCode: string): void {
  const code = rawCode.trim().toUpperCase();
  if (code.length < 4) {
    useLobby.setState({ mode: null, code: null, status: "error", connected: false, error: "Enter a valid lobby code." });
    return;
  }
  resetLobby();
  useLobby.setState({ mode: "guest", code, status: "joining", connected: false, error: null });
  const guestPeer = new Peer();
  peer = guestPeer;
  const connect = () => {
    const conn = guestPeer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
    attachConnection(conn, false);
  };
  guestPeer.on("open", connect);
  guestPeer.on("error", (err) => {
    if (useLobby.getState().mode !== "guest") return;
    const type = (err as { type?: string }).type;
    useLobby.setState({
      status: "error",
      connected: false,
      error:
        type === "peer-unavailable"
          ? `No lobby found with code ${code}. Make sure the host has started a Play round and shared the right code.`
          : `Could not join lobby: ${type ?? err.message ?? "connection failed"}`,
    });
  });
}

export function leaveLobby(): void {
  resetLobby();
}

export function lobbyInviteLink(code: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set("lobby", code);
  return url.toString();
}

// Broadcast every shared game change (coalesced to one message per tick).
useGame.subscribe((state, prev) => {
  if (applyingRemote) return;
  if (!useLobby.getState().mode) return;
  let changed = false;
  for (const key of SHARED_KEYS) {
    if (state[key] !== prev[key]) {
      changed = true;
      break;
    }
  }
  if (changed) scheduleBroadcast();
  // Leaving the game back to setup closes the room.
  if (prev.screen === "game" && state.screen === "setup" && useLobby.getState().mode) resetLobby();
});
