import { useEffect, useReducer, useRef, useState } from "react";
import { workspace } from "../../lib/agent.ts";
import { isDesktop } from "../../lib/runtime.ts";
import { writer, type Memory, type Thread } from "./library.ts";
import { changeThread, initialDesk, threadsOf, workbench, type Desk } from "./workbench.ts";

type SaveStatus = "opening" | "unavailable" | "saved" | "saving" | "error";

export function useWorkbench() {
  const [desk, dispatch] = useReducer(workbench, undefined, initialDesk);
  const [status, setStatus] = useState<SaveStatus>(isDesktop ? "opening" : "unavailable");
  const [enabled, setEnabled] = useState(false);
  const [retry, setRetry] = useState(0);
  const save = useRef<ReturnType<typeof writer> | null>(null);
  const persisted = useRef(false);
  const { current, others, projects } = desk;
  useEffect(() => {
    if (!isDesktop) return;
    let ignore = false;
    void workspace
      .load()
      .then(async ({ content, revision }) => {
        if (ignore) return;
        if (content !== null) {
          const { decodeLibrary } = await import("./library-codec.ts");
          if (ignore) return;
          dispatch({ type: "load", data: decodeLibrary(content) });
        }
        save.current = writer(workspace, revision, setStatus);
        persisted.current = content !== null;
        setEnabled(persisted.current);
        setStatus("saved");
      })
      .catch(() => {
        if (!ignore) setStatus("unavailable");
      });
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    if (!save.current || (!enabled && !persisted.current)) return;
    persisted.current = enabled;
    const threads = threadsOf({ current, others });
    void save.current(enabled ? { version: 1, threads, projects } : null);
  }, [enabled, current, others, projects, retry]);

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
      status,
      enabled,
      setEnabled,
      retry: () => {
        persisted.current = true;
        setRetry((i) => i + 1);
      },
    },
    pause: (paused: boolean) => update((state) => ({ ...state, paused })),
  };
}
