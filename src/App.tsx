import { useEffect, useRef } from "react";
import { useGame } from "./store";
import { joinLobby, useLobby } from "./lib/lobby";
import { installAutoUpdate } from "./lib/appVersion";
import SetupScreen from "./components/SetupScreen";
import GameScreen from "./components/GameScreen";
import ToastHost from "./components/ToastHost";

export default function App() {
  const screen = useGame((s) => s.screen);
  const joinedRef = useRef(false);

  // Invite links (?lobby=CODE) join from any screen and receive the host's game state.
  // Load new deployments automatically (open tabs / phones can otherwise keep old JS for days).
  useEffect(() => installAutoUpdate(), []);

  useEffect(() => {
    if (joinedRef.current) return;
    let code = "";
    try {
      code = (new URLSearchParams(window.location.search).get("lobby") ?? "").trim().toUpperCase();
    } catch {
      code = "";
    }
    if (!code) return;
    joinedRef.current = true;
    if (useLobby.getState().mode === "host") return;
    joinLobby(code);
  }, []);

  if (screen === "game") return <GameScreen />;
  return (
    <>
      <SetupScreen />
      <ToastHost />
    </>
  );
}
