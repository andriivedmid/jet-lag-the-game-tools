/** Build identifier injected by Vite at build time (Vercel commit SHA in production). */
export const APP_BUILD_ID = typeof __BUILD_ID__ !== "undefined" ? __BUILD_ID__ : "dev";

export function shortBuildId(): string {
  return APP_BUILD_ID.replace(/^local-/, "local·").slice(0, 14);
}

function currentBundlePath(): string | null {
  const scripts = Array.from(document.querySelectorAll<HTMLScriptElement>("script[src]"));
  const main = scripts.find((s) => new URL(s.src, window.location.origin).pathname.includes("/assets/")) ?? scripts[0];
  return main ? new URL(main.src, window.location.origin).pathname : null;
}

function latestBundlePathFromHtml(html: string): string | null {
  const matches = [
    ...html.matchAll(/<script[^>]*\bsrc=["']([^"']+\.js)["'][^>]*>/gi),
  ];
  const main = matches.find((m) => m[1].includes("/assets/")) ?? matches[0];
  return main ? new URL(main[1], window.location.origin).pathname : null;
}

/** True when the page HTML served right now points at a different JS bundle than the one running. */
export async function isNewVersionAvailable(): Promise<boolean> {
  try {
    const current = currentBundlePath();
    if (!current) return false; // e.g. dev server with /src/main.tsx
    const res = await fetch(`${window.location.origin}${window.location.pathname}?_v=${Date.now()}`, {
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" },
    });
    if (!res.ok) return false;
    const latest = latestBundlePathFromHtml(await res.text());
    return !!latest && latest !== current;
  } catch {
    return false;
  }
}

/**
 * Keeps long-lived tabs / phone home-screen apps from running a stale deployment forever:
 * when a new bundle is deployed, reload once (throttled) on visibility/focus/online and
 * every minute while visible. State is persisted + the lobby reconnects, so a reload is safe.
 */
export function installAutoUpdate(): () => void {
  let checking = false;
  let stopped = false;

  const check = async () => {
    if (stopped || checking || document.visibilityState === "hidden") return;
    checking = true;
    try {
      if (!(await isNewVersionAvailable())) return;
      const last = Number(sessionStorage.getItem("hsc-auto-reload-at") ?? "0");
      if (Date.now() - last < 20_000) return;
      sessionStorage.setItem("hsc-auto-reload-at", String(Date.now()));
      window.location.reload();
    } finally {
      checking = false;
    }
  };

  const onVisible = () => {
    if (document.visibilityState === "visible") void check();
  };

  void check();
  const timer = window.setInterval(() => void check(), 60_000);
  window.addEventListener("focus", onVisible);
  window.addEventListener("online", onVisible);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    window.removeEventListener("focus", onVisible);
    window.removeEventListener("online", onVisible);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
