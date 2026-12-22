import type { AgentStep } from "@kipivo/client/agent";
import {
  encodeProjects,
  encodeThread,
  maxThreadTitle,
  type Library,
  type Memory,
  type Thread,
} from "./library-codec.js";
export {
  maxCriteriaLength,
  maxMemoryLength,
  maxTaskGoal,
  maxThreadTitle,
  type Library,
  type Memory,
  type Project,
  type Run,
  type Task,
  type Thread,
} from "./library-codec.js";

export const blankMemory: Memory = { goal: "", constraints: "", decisions: "", references: "" };
export function blankThread(project: string | null = null): Thread {
  return {
    id: crypto.randomUUID(),
    project,
    title: "",
    pinned: false,
    hidden: false,
    unread: false,
    updated: Date.now(),
    messages: [],
    runs: [],
    tasks: [],
    decisions: {},
  };
}

export function titleOf(thread: Thread) {
  return (
    thread.title ||
    thread.messages[0]?.text.split("\n")[0]?.slice(0, maxThreadTitle) ||
    thread.tasks[0]?.goal.slice(0, maxThreadTitle) ||
    ""
  );
}

export function matchesThread(thread: Thread, query: string) {
  const q = query.trim().toLowerCase();
  return (
    !q ||
    titleOf(thread).toLowerCase().includes(q) ||
    thread.messages.some((m) => m.text.toLowerCase().includes(q)) ||
    thread.tasks.some((t) => t.goal.toLowerCase().includes(q))
  );
}

export function completedExchanges({ runs, messages }: Thread) {
  return runs.flatMap((r, i) => {
    if (r.status !== "done") return [];
    const user = messages[r.at];
    if (user?.role !== "user") return [];
    const assistant = messages
      .slice(r.at + 1, runs[i + 1]?.at)
      .filter((m) => m.role === "assistant")
      .map((m) => m.text)
      .join("\n\n");
    return assistant ? [{ user: user.text, assistant }] : [];
  });
}

export function settleSteps(steps: AgentStep[], interrupted: boolean): AgentStep[] {
  return steps.map((s) =>
    s.status === "running" ? { ...s, status: interrupted ? "interrupted" : "unknown" } : s,
  );
}

export type ThreadChange = { id: string; content: string | null };
export type LibraryChange = { threads: ThreadChange[]; projects?: string };

type Storage = { save(revision: string, change: LibraryChange | null): Promise<string> };

type Cache = { threads: Map<string, string>; projects: string };

function emptyCache(): Cache {
  return { threads: new Map(), projects: "[]" };
}

function baseline(data?: Library): Cache {
  const cache = emptyCache();
  if (!data) return cache;
  for (const item of data.threads) {
    const clean = encodeThread(item);
    if (clean) cache.threads.set(clean.id, JSON.stringify(clean));
  }
  cache.projects = JSON.stringify(encodeProjects(data.projects));
  return cache;
}

// Keep aligned with MAX_THREADS in apps/desktop/src-tauri/src/chat/library.rs.
const maxThreads = 4096;

function diffLibrary(data: Library, cache: Cache): LibraryChange | undefined {
  if (data.threads.length > maxThreads) throw new Error("Invalid library");
  const next = new Map<string, string>();
  for (const item of data.threads) {
    const clean = encodeThread(item);
    if (!clean) continue;
    if (next.has(clean.id)) throw new Error("Invalid library");
    next.set(clean.id, JSON.stringify(clean));
  }
  const threads: ThreadChange[] = [];
  for (const [id, content] of next) {
    if (cache.threads.get(id) !== content) threads.push({ id, content });
  }
  for (const id of cache.threads.keys()) {
    if (!next.has(id)) threads.push({ id, content: null });
  }
  const projects = JSON.stringify(encodeProjects(data.projects));
  const change: LibraryChange = { threads };
  if (projects !== cache.projects) change.projects = projects;
  if (!threads.length && change.projects === undefined) return undefined;
  return change;
}

function applyChange(cache: Cache, change: LibraryChange) {
  for (const item of change.threads) {
    if (item.content === null) cache.threads.delete(item.id);
    else cache.threads.set(item.id, item.content);
  }
  if (change.projects !== undefined) cache.projects = change.projects;
}

// At most one conditional write in flight. Changes while saving coalesce into the latest
// snapshot. A rejected revision must never trigger an unconditional overwrite.
export function writer(
  storage: Storage,
  initial: string,
  report: (state: "saving" | "saved" | "error") => void,
  initialData?: Library,
) {
  let revision = initial;
  let cache = baseline(initialData);
  let created = initialData !== undefined;
  let active: Promise<void> | undefined;
  let next: Library | null | undefined;
  async function flush() {
    // Let the caller install this promise before a no-op flush can finish and clear it.
    await Promise.resolve();
    let reportedSaving = false;
    const markSaving = () => {
      if (reportedSaving) return;
      reportedSaving = true;
      report("saving");
    };
    try {
      while (next !== undefined) {
        const value = next;
        next = undefined;
        if (value === null) {
          markSaving();
          revision = await storage.save(revision, null);
          cache = emptyCache();
          created = false;
          continue;
        }
        const change = diffLibrary(value, cache);
        if (!change && created) continue;
        const patch = change ?? { threads: [] };
        markSaving();
        revision = await storage.save(revision, patch);
        applyChange(cache, patch);
        created = true;
      }
      report("saved");
    } catch {
      next = undefined;
      report("error");
    } finally {
      active = undefined;
    }
  }
  return (content: Library | null) => {
    next = content;
    return (active ??= flush());
  };
}
