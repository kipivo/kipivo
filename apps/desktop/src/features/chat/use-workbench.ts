import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { workspace } from "../../lib/agent.js";
import { isDesktop } from "../../lib/runtime.js";
import { decodeLibraryWithRecovery } from "./library-codec.js";
import { writer, type Library, type Memory, type Thread } from "./library.js";
import { changeThread, initialDesk, threadsOf, workbench, type Desk } from "./workbench.js";

type SaveStatus = "opening" | "unavailable" | "saved" | "saving" | "error";

// A rapid A → B → A switch waits only for A's last conditional save.
// Never share a decoded library or a writer between workspaces.
const writes = new Map<string, Promise<void>>();

export function useWorkbench(owner: string | null) {
  const [desk, dispatch] = useReducer(workbench, undefined, initialDesk);
  const [status, setStatus] = useState<SaveStatus>(isDesktop && owner ? "opening" : "unavailable");
  const [enabled, setEnabled] = useState(false);
  const [partial, setPartial] = useState(false);
  const [retry, setRetry] = useState(0);
  const save = useRef<ReturnType<typeof writer> | null>(null);
  const persisted = useRef(false);
  const { current, others, projects } = desk;
  useEffect(() => {
    if (!isDesktop || !owner) return;
    let ignore = false;
    setStatus("opening");
    const storage = workspace.library(owner);
    async function restore(previous: Promise<void> | undefined) {
      try {
        if (previous) await previous;
        if (ignore) return;
        const { content, revision, skipped } = await storage.load();
        if (ignore) return;
        let initial: Library | undefined;
        if (content !== null) {
          const restored = decodeLibraryWithRecovery(content);
          initial = restored.data;
          setPartial(skipped > 0 || restored.skipped > 0);
          dispatch({ type: "load", data: restored.data });
        } else {
          setPartial(false);
        }
        save.current = writer(storage, revision, setStatus, initial);
        persisted.current = content !== null;
        setEnabled(persisted.current);
        setStatus("saved");
      } catch {
        if (!ignore) setStatus("unavailable");
      }
    }
    void restore(writes.get(owner));
    return () => {
      ignore = true;
      save.current = null;
    };
  }, [owner]);

  useLayoutEffect(() => {
    if (!owner || !save.current || (!enabled && !persisted.current)) return;
    persisted.current = enabled;
    const threads = threadsOf({ current, others });
    const pending = save.current(enabled ? { version: 1, threads, projects } : null);
    if (writes.get(owner) === pending) return;
    writes.set(owner, pending);
    void pending.then(() => {
      if (writes.get(owner) === pending) writes.delete(owner);
    });
  }, [owner, enabled, current, others, projects, retry]);

  function update(edit: (desk: Desk) => Desk) {
    dispatch({ type: "update", edit });
  }
  function editThread(id: string, edit: (thread: Thread) => Thread) {
    update((state) => changeThread(state, id, edit));
  }
  function editCurrent(edit: (thread: Thread) => Thread) {
    editThread(current.id, edit);
  }
  function memory(next: Memory) {
    update((state) => ({
      ...state,
      projects: state.projects.map((p) => (p.key === current.project ? { ...p, memory: next } : p)),
    }));
  }
  return {
    desk,
    dispatch,
    update,
    editThread,
    editCurrent,
    memory,
    project: projects.find((p) => p.key === current.project),
    storage: {
      guest: owner === "guest",
      status,
      enabled,
      partial,
      dismissPartial: () => setPartial(false),
      setEnabled,
      retry: () => {
        persisted.current = true;
        setRetry((i) => i + 1);
      },
    },
    pause: (paused: boolean) => update((state) => ({ ...state, paused })),
  };
}
