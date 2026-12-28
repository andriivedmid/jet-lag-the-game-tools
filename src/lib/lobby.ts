import { create } from "zustand";
import mqtt, { type MqttClient } from "mqtt";
import { useGame } from "../store";
import type { GameStore } from "../store";
import type { Role } from "../types";

/**
 * Lobby transport for the two-device Play/Try modes.
 *
 * Messages go through a public MQTT-over-WebSocket broker (no WebRTC NAT traversal, no
 * peer-to-peer connection to hang on "connecting"). The room code deterministically picks
 * the broker, so both devices meet on the same topic. Host snapshots are retained by the
 * broker, so a joining guest immediately receives the current game.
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

const BROKERS = ["wss://broker.emqx.io:8084/mqtt", "wss://broker.hivemq.com:8884/mqtt", "wss://test.mosquitto.org:8081/mqtt"];
const TOPIC_PREFIX = "hsc/play/v1/";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SESSION_KEY = "hsc-lobby-session-v1";

interface LobbySession {
  mode: LobbyMode;
  code: string;
}

function readSession(): LobbySession | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LobbySession> | null;
    if (!parsed || (parsed.mode !== "host" && parsed.mode !== "guest") || typeof parsed.code !== "string" || parsed.code.length < 4) return null;
    return { mode: parsed.mode, code: parsed.code };
  } catch {
    return null;
  }
}

function writeSession(session: LobbySession | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

let sessionWasConnected = false;

let client: MqttClient | null = null;
let activeTopic = "";
let activeBroker = "";
let myClientId = "";
let applyingRemote = false;
let sendTimer: ReturnType<typeof setTimeout> | null = null;
let sendChain: Promise<void> = Promise.resolve();
let lastSent = "";
let joinTimeout: ReturnType<typeof setTimeout> | null = null;

type SharedState = Pick<
  GameStore,
  | "screen"
  | "config"
  | "phase"
  | "gameStarted"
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
  | "pausedForQuestion"
  | "pendingPauseAt"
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
  "gameStarted",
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
  "pausedForQuestion",
  "pendingPauseAt",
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

function makeClientId(): string {
  return `hsc_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

function codeHash(code: string): number {
  let h = 0;
  for (let i = 0; i < code.length; i++) h = (h * 31 + code.charCodeAt(i)) >>> 0;
  return h;
}

function brokerFor(code: string): string {
  return BROKERS[codeHash(code) % BROKERS.length];
}

/** Gzip+base64 payloads keep large board snapshots well under broker packet limits. */
async function encodeMessage(msg: unknown): Promise<string> {
  const json = JSON.stringify(msg);
  if (typeof CompressionStream === "undefined" || typeof btoa === "undefined") return `j:${json}`;
  try {
    const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
    const buf = await new Response(stream).arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = "";
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return `z:${btoa(binary)}`;
  } catch {
    return `j:${json}`;
  }
}

async function decodeMessage(payload: string): Promise<unknown> {
  const text = typeof payload === "string" ? payload : String(payload);
  if (text.startsWith("j:")) return JSON.parse(text.slice(2));
  if (text.startsWith("z:") && typeof DecompressionStream !== "undefined") {
    const binary = atob(text.slice(2));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return JSON.parse(await new Response(stream).text());
  }
  return JSON.parse(text);
}

function clearTimers(): void {
  if (sendTimer) {
    clearTimeout(sendTimer);
    sendTimer = null;
  }
  if (joinTimeout) {
    clearTimeout(joinTimeout);
    joinTimeout = null;
  }
}

function resetLobby(error: string | null = null, clearSession = false): void {
  clearTimers();
  if (clearSession) {
    writeSession(null);
    sessionWasConnected = false;
  }
  const oldClient = client;
  const oldTopic = activeTopic;
  const wasHost = useLobby.getState().mode === "host";
  client = null;
  activeTopic = "";
  activeBroker = "";
  lastSent = "";
  sendChain = Promise.resolve();
  if (oldClient) {
    try {
      // Clear the retained host snapshot so a future guest doesn't receive a stale game.
      if (wasHost && oldTopic && oldClient.connected) oldClient.publish(oldTopic, "", { retain: true, qos: 1 });
      oldClient.end(true);
    } catch {
      // ignore
    }
  }
  useLobby.setState({
    mode: null,
    code: null,
    status: error ? "error" : "idle",
    connected: false,
    error,
  });
}

function hostRole(): Role {
  return useGame.getState().config?.playRole === "hider" ? "hider" : "seeker";
}

function publishCurrent(retain: boolean): void {
  const lobby = useLobby.getState();
  if (!lobby.mode || !client) return;
  const snap = sharedSnapshot();
  const json = JSON.stringify(snap);
  if (!retain && json === lastSent) return; // host retained snapshots are always refreshed
  lastSent = json;
  const msg =
    lobby.mode === "host"
      ? { type: "state", from: myClientId, hostRole: hostRole(), state: snap }
      : { type: "update", from: myClientId, state: snap };
  const myClient = client;
  const topic = activeTopic;
  sendChain = sendChain
    .then(async () => {
      const payload = await encodeMessage(msg);
      if (client === myClient && myClient.connected) {
        myClient.publish(topic, payload, { qos: 1, retain });
      }
    })
    .catch(() => {
      // ignore transient send errors; the next state change sends a fresh snapshot
    });
}

function scheduleBroadcast(force = false): void {
  if (sendTimer) return;
  sendTimer = setTimeout(() => {
    sendTimer = null;
    if (force) lastSent = "";
    publishCurrent(useLobby.getState().mode === "host");
  }, 40);
}

function applyRemoteState(remote: Partial<SharedState>, isHost: boolean): void {
  const local = useGame.getState();
  // The host's own config decides the host role; the guest is always the other side.
  // Deriving both sides explicitly also repairs a stale/corrupted local role on reconnect.
  const localHostRole: Role = local.config?.playRole === "hider" ? "hider" : "seeker";
  const hostStateRole: Role = remote.config?.playRole === "hider" ? "hider" : "seeker";
  const nextRole: Role = isHost ? localHostRole : hostStateRole === "seeker" ? "hider" : "seeker";
  const nextAuto = isHost ? local.autoAnswer : remote.config?.playMode === "try";
  applyingRemote = true;
  try {
    useGame.setState({
      ...remote,
      role: nextRole,
      autoAnswer: nextAuto,
      // Per-device UI state never comes from the other side.
      busy: null,
      pickMode: null,
      mapPreview: null,
      selectedDefId: null,
      selectedCategory: null,
      customDistance: local.customDistance,
      toasts: local.toasts,
    } as Partial<GameStore>);
  } finally {
    applyingRemote = false;
  }
}

async function onMessage(topic: string, payload: Uint8Array | string): Promise<void> {
  if (topic !== activeTopic) return;
  const lobby = useLobby.getState();
  if (!lobby.mode) return;
  type LobbyMsg = { type?: string; from?: string; state?: SharedState };
  let msg: LobbyMsg | null = null;
  try {
    msg = (await decodeMessage(typeof payload === "string" ? payload : new TextDecoder().decode(payload))) as LobbyMsg;
  } catch {
    return;
  }
  if (!msg || msg.from === myClientId) return;

  if (lobby.mode === "guest") {
    if (msg.type !== "state" || !msg.state) return;
    applyRemoteState(msg.state, false);
    if (joinTimeout) {
      clearTimeout(joinTimeout);
      joinTimeout = null;
    }
    sessionWasConnected = true;
    useLobby.setState({ status: "connected", connected: true, error: null });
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
    return;
  }

  // Host
  if (msg.type === "hello") {
    sessionWasConnected = true;
    useLobby.setState({ status: "connected", connected: true, error: null });
    // Reply immediately with the current retained snapshot.
    scheduleBroadcast(true);
    return;
  }
  if (msg.type === "update" && msg.state) {
    sessionWasConnected = true;
    useLobby.setState({ status: "connected", connected: true, error: null });
    applyRemoteState(msg.state, true);
    // Refresh the retained snapshot so later joins/refreshes see the guest's latest state.
    scheduleBroadcast(true);
  }
}

function connectBroker(code: string, onReady: (c: MqttClient) => void, onFailure: (message: string) => void): void {
  const broker = brokerFor(code);
  activeBroker = broker;
  myClientId = makeClientId();
  activeTopic = `${TOPIC_PREFIX}${code}`;
  let settled = false;
  let c: MqttClient;
  try {
    c = mqtt.connect(broker, {
      clientId: myClientId,
      clean: true,
      reconnectPeriod: 0,
      connectTimeout: 10000,
      keepalive: 30,
      protocolVersion: 4,
    });
  } catch (err) {
    onFailure(err instanceof Error ? err.message : "Could not start lobby connection.");
    return;
  }
  client = c;
  const fail = (message: string) => {
    if (settled) return;
    settled = true;
    clearTimers();
    const cur = useLobby.getState();
    if (cur.mode && client === c) {
      try {
        c.end(true);
      } catch {
        // ignore
      }
      if (client === c) client = null;
      useLobby.setState({ status: "error", connected: false, error: message });
    }
  };
  c.on("connect", () => {
    if (settled || client !== c) return;
    settled = true;
    if (joinTimeout) {
      clearTimeout(joinTimeout);
      joinTimeout = null;
    }
    c.subscribe(activeTopic, { qos: 1 }, (err) => {
      if (err) {
        if (client === c) {
          client = null;
          useLobby.setState({ status: "error", connected: false, error: "Could not subscribe to the lobby channel." });
        }
        return;
      }
      onReady(c);
    });
  });
  c.on("message", (topic: string, payload: Uint8Array | string) => {
    void onMessage(topic, payload);
  });
  c.on("error", (err: Error) => {
    fail(`Lobby connection failed: ${err?.message ?? "network error"}. Check your connection and retry.`);
  });
  c.on("close", () => {
    if (client !== c) return;
    const cur = useLobby.getState();
    if (!cur.mode) return;
    if (!settled) {
      fail("Lobby connection closed before connecting. Retry.");
      return;
    }
    client = null;
    useLobby.setState({
      status: "error",
      connected: false,
      error: cur.connected ? "Lobby connection lost. Retry or rejoin." : "Lobby connection closed. Retry.",
    });
  });
  // Hard handshake timeout so the UI never sits on "connecting…" forever.
  joinTimeout = setTimeout(() => {
    fail("Lobby connection timed out. Check your internet connection and retry.");
  }, 12000);
}

/** Host a Play/Try round: creates (or resumes) a room code and waits for the other device. */
export function hostLobby(inputCode?: string): void {
  const current = useLobby.getState();
  if (current.mode === "host" && current.code && client && current.status !== "error") return;
  const saved = readSession();
  const code = (
    inputCode ??
    (current.mode === "host" && current.code ? current.code : saved?.mode === "host" ? saved.code : makeCode())
  )
    .trim()
    .toUpperCase();
  resetLobby();
  sessionWasConnected = false;
  writeSession({ mode: "host", code });
  useLobby.setState({ mode: "host", code, status: "starting", connected: false, error: null });
  connectBroker(
    code,
    () => {
      if (joinTimeout) {
        clearTimeout(joinTimeout);
        joinTimeout = null;
      }
      if (useLobby.getState().mode !== "host") return;
      useLobby.setState({ status: "waiting", connected: false, error: null });
      // Publish the retained host snapshot immediately; guests get it the moment they subscribe.
      scheduleBroadcast(true);
    },
    (message) => {
      const cur = useLobby.getState();
      if (cur.mode === "host") useLobby.setState({ status: "error", connected: false, error: message });
    },
  );
}

/** Join a host's Play/Try lobby by room code (host must already have started the round). */
export function joinLobby(rawCode: string): void {
  const code = rawCode.trim().toUpperCase();
  if (code.length < 4) {
    useLobby.setState({ mode: null, code: null, status: "error", connected: false, error: "Enter a valid lobby code." });
    return;
  }
  resetLobby();
  sessionWasConnected = false;
  writeSession({ mode: "guest", code });
  useLobby.setState({ mode: "guest", code, status: "joining", connected: false, error: null });
  connectBroker(
    code,
    (c) => {
      if (useLobby.getState().mode !== "guest") return;
      // Ask the host to (re)publish its retained state, and keep a hard timeout for a reply.
      c.publish(activeTopic, JSON.stringify({ type: "hello", from: myClientId }), { qos: 1 });
      joinTimeout = setTimeout(() => {
        if (useLobby.getState().mode === "guest" && useLobby.getState().status !== "connected") {
          failJoin(code);
        }
      }, 12000);
    },
    (message) => {
      const cur = useLobby.getState();
      if (cur.mode === "guest") useLobby.setState({ status: "error", connected: false, error: message });
    },
  );
}

function failJoin(code: string): void {
  const cur = useLobby.getState();
  if (cur.mode !== "guest") return;
  useLobby.setState({
    status: "error",
    connected: false,
    error: `No response from lobby ${code}. Make sure the host has started a Play/Try round and is still online.`,
  });
}

export function leaveLobby(): void {
  resetLobby(null, true);
}

/** Called before starting a brand-new round so the new game gets a fresh lobby code. */
export function clearLobbySession(): void {
  writeSession(null);
  sessionWasConnected = false;
}

/** Resume (or start) the right lobby for a two-device round in the game screen. */
export function ensureLobbyForGame(): void {
  const g = useGame.getState();
  const cfg = g.config;
  if (!cfg || !g.board) return;
  const mode = cfg.playMode ?? "sandbox";
  if (mode !== "play" && mode !== "try") return;
  const hostRole: Role = cfg.playRole === "hider" ? "hider" : "seeker";
  const guestRole: Role = hostRole === "seeker" ? "hider" : "seeker";
  const cur = useLobby.getState();
  const saved = readSession();
  // The saved/current lobby session decides which side this device is on. Roles are fixed
  // for the whole round, so never start a new host lobby just because `role` got stale.
  const sessionMode = cur.mode ?? saved?.mode ?? null;
  const sessionCode = cur.mode === "host" || cur.mode === "guest" ? cur.code : saved?.code ?? null;

  if (sessionMode === "host") {
    if (g.role !== hostRole) useGame.setState({ role: hostRole });
    if (cur.mode === "host" && cur.code && client && cur.status !== "error") return;
    hostLobby(cur.mode === "host" && cur.code ? cur.code : sessionCode ?? undefined);
    return;
  }
  if (sessionMode === "guest") {
    if (g.role !== guestRole) useGame.setState({ role: guestRole });
    if (cur.mode === "guest" && cur.code && client && cur.status !== "error") return;
    if (sessionCode) {
      joinLobby(sessionCode);
      // Auto-retry on wake/focus until the host has reconnected to the same room code.
      sessionWasConnected = true;
    }
    return;
  }
  // No lobby session yet: the host device opens a new room (the guest joins with a code
  // from Setup, which creates its guest session before entering the game screen).
  if (g.role === hostRole) hostLobby();
}

/** Auto-reconnect after a phone wakes / connection drops (same room code, same session). */
export function reconnectLobbyIfNeeded(): void {
  const cur = useLobby.getState();
  if (cur.status !== "error" || !cur.mode || !cur.code) return;
  if (cur.mode === "guest" && !sessionWasConnected) return;
  if (cur.mode === "host") hostLobby(cur.code);
  else joinLobby(cur.code);
}

// Broadcast every shared game change (coalesced to one message per tick).
useGame.subscribe((state, prev) => {
  if (applyingRemote) return;
  if (!useLobby.getState().mode || !client) return;
  let changed = false;
  for (const key of SHARED_KEYS) {
    if (state[key] !== prev[key]) {
      changed = true;
      break;
    }
  }
  if (changed) scheduleBroadcast();
  // Leaving the game back to setup closes the room.
  if (prev.screen === "game" && state.screen === "setup" && useLobby.getState().mode) resetLobby(null, true);
});
