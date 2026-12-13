import { useDaily } from "../../hooks/use-daily";
import type { CoreRpcClient } from "@kipivo/client";
import type { BotDesk } from "@kipivo/protocol/domain";
import { useEffect, useMemo, useState } from "react";
import { projectChanges, taskBrief } from "../../lib/bot-workbench";

// One account-scoped poll serves the global status and the task center.
export function useBotActivity(rpc: CoreRpcClient, connected: boolean, userId?: string) {
  const key = "kipivo.watch." + JSON.stringify(userId);
  const [watch, setWatch] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const [baseline, setBaseline] = useState<Record<string, string>>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(key + ".seen") ?? "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      if (watch) {
        localStorage.setItem(key, "1");
        localStorage.setItem(key + ".seen", JSON.stringify(baseline));
      } else {
        localStorage.removeItem(key);
        localStorage.removeItem(key + ".seen");
      }
    } catch {
      /* Private webviews may keep preferences in memory only. */
    }
  }, [key, watch, baseline]);
  const [data, setData] = useState<BotDesk>();
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!connected) {
      setData(undefined);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      try {
        const next = await rpc.botWorkbench.snapshot({ watchProjects: watch });
        if (!live) return;
        setError(false);
        setData(next);
        if (watch) setBaseline((b) => projectChanges(next.bots, b).next);
      } catch {
        if (!live) return;
        setError(true);
        setData(undefined);
      }
      timer = setTimeout(() => void update(), 20000);
    }
    void update();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [rpc, connected, refresh, watch]);
  const brief = useMemo(() => taskBrief(data?.events ?? []), [data]);
  const projects = watch && data ? projectChanges(data.bots, baseline).changes : [];
  const daily = useDaily(
    rpc,
    data,
    userId,
    projects.map((p) => p.id),
  );
  return {
    daily,
    projects,
    watch,
    setWatch: (v: boolean) => {
      setWatch(v);
      setBaseline({});
    },
    ack: (id: string, rev: string) => setBaseline((b) => ({ ...b, [id]: rev })),
    data,
    error,
    refresh,
    reload: () => setRefresh((v) => v + 1),
    brief,
  };
}
