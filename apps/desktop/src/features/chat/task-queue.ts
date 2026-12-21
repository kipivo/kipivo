import type { ChatAccess } from "../../lib/agent.ts";
import type { Task, Thread } from "./library.ts";

export function nextTask(thread: Thread, now: number) {
  const completed = new Set(
    thread.tasks.filter((t) => t.status === "review" || t.status === "done").map((t) => t.id),
  );
  const messages = new Set(thread.tasks.filter((t) => t.role === "message").map((t) => t.id));
  const lastReply = thread.runs.findLastIndex(
    (r) => r.status === "done" && (!r.task || messages.has(r.task)),
  );
  const eligible = thread.tasks.filter(
    (t) =>
      t.status === "queued" &&
      (!t.after || completed.has(t.after)) &&
      (t.afterTurn === undefined || lastReply >= t.afterTurn),
  );
  return (
    eligible.find((t) => !t.due || t.due <= now) ??
    eligible.sort((a, b) => (a.due ?? 0) - (b.due ?? 0))[0]
  );
}

export function changeTask(thread: Thread, id: string, status: Task["status"]): Thread {
  const canceled = new Set([id]);
  return {
    ...thread,
    tasks: thread.tasks.map((t) => {
      if (t.id === id) return { ...t, status };
      if (
        status === "canceled" &&
        t.after &&
        canceled.has(t.after) &&
        (t.status === "queued" || t.status === "blocked")
      ) {
        canceled.add(t.id);
        return { ...t, status: "canceled" };
      }
      return t;
    }),
  };
}

// A restored task has no live permission choice. It may restart read-only.
// An explicit downgrade is also safe when the previous grant has been revoked.
export function canResume(task: Task, current: ChatAccess, original?: ChatAccess) {
  if (current === "readOnly") return true;
  return (
    current === original &&
    task.role !== "review" &&
    task.role !== "verify" &&
    !task.review &&
    task.due === undefined &&
    task.afterTurn === undefined
  );
}
