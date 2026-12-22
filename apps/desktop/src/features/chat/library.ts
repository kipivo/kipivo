import type { AgentStep } from "@kipivo/client/agent";
import { maxThreadTitle, type Library, type Memory, type Thread } from "./library-codec.js";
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

type Storage = { save(revision: string, content: string | null): Promise<string> };

// At most one conditional write in flight. Changes while saving coalesce into the latest
// snapshot. A rejected revision must never trigger an unconditional overwrite.
export function writer(
  storage: Storage,
  initial: string,
  report: (state: "saving" | "saved" | "error") => void,
) {
  let revision = initial;
  let active: Promise<void> | undefined;
  let next: Library | null | undefined;
  async function flush() {
    report("saving");
    try {
      while (next !== undefined) {
        const value = next;
        next = undefined;
        const content =
          value === null ? null : (await import("./library-codec.js")).encodeLibrary(value);
        revision = await storage.save(revision, content);
      }
      report("saved");
    } catch {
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
