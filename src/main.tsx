import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { useGame } from "./store";

if (import.meta.env.DEV) {
  (window as unknown as { __gameStore?: typeof useGame }).__gameStore = useGame;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
