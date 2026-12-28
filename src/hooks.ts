import { useEffect, useState } from "react";

/** Re-render on an interval so clocks and countdowns stay live. */
export function useTick(ms = 500): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    const id = setInterval(bump, ms);
    // Phones/background tabs throttle timers while asleep: force a fresh render the moment
    // the app becomes visible again so wall-clock timers catch up immediately.
    const onVisible = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") bump();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", bump);
    window.addEventListener("pageshow", bump);
    window.addEventListener("online", bump);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", bump);
      window.removeEventListener("pageshow", bump);
      window.removeEventListener("online", bump);
    };
  }, [ms]);
  return tick;
}
