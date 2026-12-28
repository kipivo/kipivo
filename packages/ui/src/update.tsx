import { useEffect, useState } from "react";

interface UpdateNoticeProps {
  message: string;
  refresh: string;
  later: string;
}

// Observe the current site only. A separately deployed API may have a different release.
export function UpdateNotice({ message, refresh, later }: UpdateNoticeProps) {
  const [available, setAvailable] = useState<string>();
  const [dismissed, setDismissed] = useState<string>();

  useEffect(() => {
    let baseline: string | undefined;
    let request: AbortController | undefined;
    let closed = false;

    async function check() {
      if (closed || document.hidden || request || !navigator.onLine) return;
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch("/version", {
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
          signal: controller.signal,
        });
        if (!response.ok || !response.headers.get("Content-Type")?.startsWith("application/json"))
          return;
        const version = (await response.json())?.version;
        if (closed || typeof version !== "string" || !/^[0-9a-f]{20}$/.test(version)) return;
        baseline ??= version;
        setAvailable(version === baseline ? undefined : version);
      } catch {
        // Keep the page usable offline and retry on the next visible interval.
      } finally {
        window.clearTimeout(timeout);
        request = undefined;
      }
    }

    const timer = window.setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    window.addEventListener("pageshow", check);
    void check();
    return () => {
      closed = true;
      request?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
      window.removeEventListener("pageshow", check);
    };
  }, []);

  if (!available || dismissed === available) return null;
  return (
    <aside className="kipivo-update" aria-label={message}>
      <p role="status">{message}</p>
      <div>
        <button type="button" onClick={() => setDismissed(available)}>
          {later}
        </button>
        <button type="button" onClick={() => window.location.reload()}>
          {refresh}
        </button>
      </div>
    </aside>
  );
}
