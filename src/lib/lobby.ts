import { create } from "zustand";
import mqtt, { type MqttClient } from "mqtt";
import { useGame } from "../store";
import type { GameStore } from "../store";
import type { Role } from "../types";

/**
 * Lobby transport for the two-device Play/Try modes.
 *
 * Messages go through public MQTT-over-WebSocket relays (no WebRTC NAT traversal, no
 * peer-to-peer connection to hang on "connecting"). Every device connects to ALL relays
 * in parallel and publishes/subscribes on the same room topic on each, so one dead or
 * region-blocked broker cannot stop the room. Host snapshots are retained on each relay,
 * so a joining guest immediately receives the current game from whichever relay works.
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

const BROKERS = [
  "wss://broker.emqx.io:8084/mqtt",
  "wss://broker.hivemq.com:8884/mqtt",
  "wss://broker-cn.emqx.io:8084/mqtt",
];
const TOPIC_PREFIX = "hsc/play/v1/";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SESSION_KEY = "hsc-lobby-session-v1";
const BROKER_CONNECT_TIMEOUT_MS = 6000;
const JOIN_REPLY_TIMEOUT_MS = 9000;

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

interface RelayConn {
  url: string;
  client: MqttClient;
  /** Subscribed successfully and still usable. */
  ready: boolean;
  failed: boolean;
  connectTimer: ReturnType<typeof setTimeout> | null;
}

let sessionWasConnected = false;

let conns: RelayConn[] = [];
let lobbyGen = 0;
let activeTopic = "";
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

function brokerHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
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

function closeRelay(conn: RelayConn, clearRetained: boolean, topic: string): void {
  if (conn.connectTimer) {
    clearTimeout(conn.connectTimer);
    conn.connectTimer = null;
  }
  conn.failed = true;
  conn.ready = false;
  try {
    // Clear the retained host snapshot so a future guest doesn't receive a stale game.
    if (clearRetained && topic && conn.client.connected) conn.client.publish(topic, "", { retain: true, qos: 1 });
    conn.client.end(true);
  } catch {
    // ignore
  }
}

function resetLobby(error: string | null = null, clearSession = false): void {
  lobbyGen += 1;
  clearTimers();
  if (clearSession) {
    writeSession(null);
    sessionWasConnected = false;
  }
  const oldConns = conns;
  const oldTopic = activeTopic;
  const wasHost = useLobby.getState().mode === "host";
  conns = [];
  activeTopic = "";
  lastSent = "";
  sendChain = Promise.resolve();
  for (const conn of oldConns) closeRelay(conn, wasHost, oldTopic);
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

function hasActiveRelay(): boolean {
  return conns.some((c) => !c.failed);
}

function publishCurrent(retain: boolean): void {
  const lobby = useLobby.getState();
  if (!lobby.mode || !conns.length) return;
  const ready = conns.filter((c) => c.ready && !c.failed && c.client.connected);
  if (!ready.length) return;
  const snap = sharedSnapshot();
  const json = JSON.stringify(snap);
  if (!retain && json === lastSent) return; // host retained snapshots are always refreshed
  lastSent = json;
  const msg =
    lobby.mode === "host"
      ? { type: "state", from: myClientId, hostRole: hostRole(), state: snap }
      : { type: "update", from: myClientId, state: snap };
  const gen = lobbyGen;
  const topic = activeTopic;
  sendChain = sendChain
    .then(async () => {
      const payload = await encodeMessage(msg);
      if (gen !== lobbyGen) return;
      for (const conn of conns) {
        if (conn.ready && !conn.failed && conn.client.connected) {
          conn.client.publish(topic, payload, { qos: 1, retain });
        }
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

function connectAllBrokers(code: string, onBrokerReady: (conn: RelayConn) => void, onAllFailed: (message: string) => void): void {
  const gen = lobbyGen;
  activeTopic = `${TOPIC_PREFIX}${code}`;
  myClientId = makeClientId();
  conns = [];
  let lastError = "";
  let failedNotified = false;

  const failAllRelays = () => {
    if (gen !== lobbyGen || failedNotified) return;
    if (conns.some((c) => !c.failed)) return;
    if (conns.some((c) => c.ready && c.client.connected)) return;
    failedNotified = true;
    const cur = useLobby.getState();
    const message = lastError
      ? `Lobby connection failed on all relays (${lastError}). Check your connection and retry.`
      : "Could not reach any lobby relay. Check your internet connection and retry.";
    for (const conn of conns) closeRelay(conn, false, "");
    if (cur.mode) useLobby.setState({ status: "error", connected: false, error: message });
    onAllFailed(message);
  };

  for (const url of BROKERS) {
    let c: MqttClient;
    try {
      c = mqtt.connect(url, {
        clientId: myClientId,
        clean: true,
        reconnectPeriod: 0,
        connectTimeout: BROKER_CONNECT_TIMEOUT_MS,
        keepalive: 30,
        protocolVersion: 4,
      });
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Could not start lobby connection.";
      continue;
    }
    const conn: RelayConn = { url, client: c, ready: false, failed: false, connectTimer: null };
    conns.push(conn);
    let settled = false; // connect + subscribe finished for this relay
    let failed = false; // this relay is unusable

    const failConn = (message: string) => {
      if (failed || settled || gen !== lobbyGen) return;
      failed = true;
      if (conn.connectTimer) {
        clearTimeout(conn.connectTimer);
        conn.connectTimer = null;
      }
      conn.failed = true;
      lastError = message;
      try {
        c.end(true);
      } catch {
        // ignore
      }
      failAllRelays();
    };

    conn.connectTimer = setTimeout(() => {
      failConn(`${brokerHost(url)} timed out`);
    }, BROKER_CONNECT_TIMEOUT_MS + 1500);

    c.on("connect", () => {
      if (failed || settled || gen !== lobbyGen) return;
      c.subscribe(activeTopic, { qos: 1 }, (err) => {
        if (failed || settled || gen !== lobbyGen) return;
        if (err) {
          failConn(`could not subscribe on ${brokerHost(url)} (${err.message})`);
          return;
        }
        settled = true;
        if (conn.connectTimer) {
          clearTimeout(conn.connectTimer);
          conn.connectTimer = null;
        }
        conn.ready = true;
        onBrokerReady(conn);
      });
    });
    c.on("message", (topic: string, payload: Uint8Array | string) => {
      if (gen === lobbyGen) void onMessage(topic, payload);
    });
    c.on("error", (err: Error) => {
      if (failed || settled || gen !== lobbyGen) return;
      failConn(`${brokerHost(url)}: ${err?.message ?? "network error"}`);
    });
    c.on("close", () => {
      if (gen !== lobbyGen) return;
      if (!settled) {
        failConn(`${brokerHost(url)} closed before connecting`);
        return;
      }
      if (failed) return;
      failed = true;
      conn.failed = true;
      conn.ready = false;
      // One relay dropping is fine as long as another relay is still ready; only fail
      // the lobby when every connected relay is gone and none are still connecting.
      if (!conns.some((k) => !k.failed)) {
        const cur = useLobby.getState();
        if (!cur.mode) return;
        useLobby.setState({
          status: "error",
          connected: false,
          error: cur.connected ? "Lobby connection lost on all relays. Retry or rejoin." : "Lobby connection closed on all relays. Retry.",
        });
        onAllFailed("Lobby connection closed on all relays.");
      }
    });
  }

  if (!conns.length) failAllRelays();
}

/** Host a Play/Try round: creates (or resumes) a room code and waits for the other device. */
export function hostLobby(inputCode?: string): void {
  const current = useLobby.getState();
  if (current.mode === "host" && current.code && hasActiveRelay() && current.status !== "error") return;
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
  connectAllBrokers(
    code,
    (conn) => {
      if (useLobby.getState().mode !== "host") return;
      const cur = useLobby.getState();
      if (cur.status !== "connected") useLobby.setState({ status: "waiting", connected: false, error: null });
      // Publish the retained host snapshot immediately on every ready relay; guests get it
      // the moment they subscribe to whichever relay reaches them.
      if (conn.ready) scheduleBroadcast(true);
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
  connectAllBrokers(
    code,
    (conn) => {
      if (useLobby.getState().mode !== "guest") return;
      // Ask the host to (re)publish its retained state on this relay too.
      try {
        conn.client.publish(activeTopic, JSON.stringify({ type: "hello", from: myClientId }), { qos: 1 });
      } catch {
        // ignore transient publish errors; the retained snapshot may already be on this relay
      }
      if (!joinTimeout) {
        joinTimeout = setTimeout(() => {
          joinTimeout = null;
          if (useLobby.getState().mode === "guest" && useLobby.getState().status !== "connected") {
            failJoin(code);
          }
        }, JOIN_REPLY_TIMEOUT_MS);
      }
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
    if (cur.mode === "host" && cur.code && hasActiveRelay() && cur.status !== "error") return;
    hostLobby(cur.mode === "host" && cur.code ? cur.code : sessionCode ?? undefined);
    return;
  }
  if (sessionMode === "guest") {
    if (g.role !== guestRole) useGame.setState({ role: guestRole });
    if (cur.mode === "guest" && cur.code && hasActiveRelay() && cur.status !== "error") return;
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
  if (!useLobby.getState().mode || !hasActiveRelay()) return;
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
