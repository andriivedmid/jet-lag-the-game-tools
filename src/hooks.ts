import { useEffect, useState } from "react";

/** Re-render on an interval so clocks and countdowns stay live. */
export function useTick(ms = 500): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
  return tick;
}
