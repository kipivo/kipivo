import { useDaily } from "../../hooks/use-daily";
import type { CoreRpcClient } from "@kipivo/client";
import type { BotDesk } from "@kipivo/protocol/domain";
import { useEffect, useMemo } from "react";
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import { projectChanges, taskBrief } from "../../lib/bot-workbench";

function readWatch(key: string) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}
function readBaseline(key: string): Record<string, string> {
  try {
    const value = JSON.parse(localStorage.getItem(key + ".seen") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
function createActivityStore(key: string) {
  const store = createStore(() => ({
    watch: readWatch(key),
    baseline: readBaseline(key),
    data: undefined as BotDesk | undefined,
    error: false,
    refresh: 0,
  }));
  const set = store.setState;
  return {
    store,
    setWatch: (watch: boolean) => set({ watch, baseline: {} }),
    ack: (id: string, rev: string) =>
      set(({ baseline }) => ({ baseline: { ...baseline, [id]: rev } })),
    reload: () => set((s) => ({ refresh: s.refresh + 1 })),
    clear: (error: boolean) => set({ data: undefined, error }),
    received: (data: BotDesk) =>
      set(({ watch, baseline }) => ({
        error: false,
        data,
        baseline: watch ? projectChanges(data.bots, baseline).next : baseline,
      })),
  };
}

// One account-scoped poll serves the global status and the task center.
export function useBotActivity(rpc: CoreRpcClient, connected: boolean, userId?: string) {
  const key = "kipivo.watch." + JSON.stringify(userId);
  const activity = useMemo(() => createActivityStore(key), [key]);
  const { watch, baseline, data, error, refresh } = useStore(activity.store);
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
  useEffect(() => {
    if (!connected) {
      activity.clear(false);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      try {
        const next = await rpc.botWorkbench.snapshot({ watchProjects: watch });
        if (!live) return;
        activity.received(next);
      } catch {
        if (!live) return;
        activity.clear(true);
      }
      timer = setTimeout(() => void update(), 20000);
    }
    void update();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [rpc, connected, refresh, watch, activity]);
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
    setWatch: activity.setWatch,
    ack: activity.ack,
    data,
    error,
    refresh,
    reload: activity.reload,
    brief,
  };
}
