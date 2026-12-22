import { TaskError, type Action, type Task, type TaskList } from "@kipivo/client/tasks";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { backgroundClient } from "../../lib/agent.js";
import { isDesktop } from "../../lib/runtime.js";

type State = {
  status: "connecting" | "online" | "offline" | "unavailable";
  list?: TaskList;
  busy: boolean;
  error?: TaskError["reason"];
};
type Change = Exclude<Action, { type: "sync" | "get" }>;

export function pending(task: Task) {
  return task.status === "running" || task.status === "queued";
}

function tracker(owner: string) {
  const client = backgroundClient(owner);
  const listeners = new Set<() => void>();
  let state: State = { status: "connecting", busy: false };
  let refreshing: Promise<void> | undefined;

  function publish(next: State) {
    state = next;
    for (const listener of listeners) listener();
  }

  async function sync() {
    try {
      const list = await client.sync(state.list);
      if (list !== state.list || state.status !== "online")
        publish({ ...state, list, status: "online" });
    } catch (error) {
      const status =
        error instanceof TaskError && error.reason === "offline" ? "offline" : "unavailable";
      if (state.status !== status) publish({ ...state, status, list: undefined });
    }
  }

  function refresh() {
    if (refreshing || state.busy || !listeners.size) return;
    refreshing = sync().finally(() => {
      refreshing = undefined;
    });
  }

  // Serialize a write with the outstanding poll, then fetch the committed state.
  // Never resend a mutation when a reply is lost.
  async function change(action: Change) {
    if (state.busy || !listeners.size) return false;
    publish({ ...state, busy: true, error: undefined });
    let success = false;
    try {
      await refreshing;
      if (!listeners.size) return false;
      await client.change(action);
      success = true;
      if (action.type === "stop") publish({ status: "offline", busy: true });
    } catch (error) {
      publish({ ...state, error: error instanceof TaskError ? error.reason : "unavailable" });
    } finally {
      if (listeners.size && !(success && action.type === "stop")) await sync();
      publish({ ...state, busy: false });
    }
    return success;
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => state,
    refresh,
    change,
    clearError: () => {
      if (state.error) publish({ ...state, error: undefined });
    },
    get: client.get,
  };
}

const inactive: State = { status: "offline", busy: false };
const noop = () => () => {};
const empty = () => inactive;

export function useBackground(owner: string | null, ready: boolean) {
  const service = useMemo(
    () => (isDesktop && owner && ready ? tracker(owner) : null),
    [owner, ready],
  );
  const state = useSyncExternalStore(service?.subscribe ?? noop, service?.snapshot ?? empty);
  const tasks = state.list?.tasks ?? [];
  const active = tasks.filter(pending).length;
  const attention = tasks.filter((t) => t.status === "failed" || t.status === "interrupted").length;
  useEffect(() => {
    if (!service) return;
    service.refresh();
    const poll = setInterval(
      () => {
        if (!document.hidden) service.refresh();
      },
      active ? 1500 : 10000,
    );
    window.addEventListener("focus", service.refresh);
    return () => {
      clearInterval(poll);
      window.removeEventListener("focus", service.refresh);
    };
  }, [service, active]);
  return service ? { ...service, ...state, tasks, active, attention } : null;
}

export type Background = NonNullable<ReturnType<typeof useBackground>>;
