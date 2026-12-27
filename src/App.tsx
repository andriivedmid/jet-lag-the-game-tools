import { useGame } from "./store";
import SetupScreen from "./components/SetupScreen";
import GameScreen from "./components/GameScreen";
import ToastHost from "./components/ToastHost";

export default function App() {
  const screen = useGame((s) => s.screen);
  if (screen === "game") return <GameScreen />;
  return (
    <>
      <SetupScreen />
      <ToastHost />
    </>
  );
}
