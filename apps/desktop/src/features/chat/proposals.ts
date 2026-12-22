import type { Thread } from "./library.js";

export type Proposal = {
  key: string;
  at: number;
  patch: string;
  decision?: "applied" | "dismissed";
};

export function proposals(thread: Thread): Proposal[] {
  if (!thread.project) return [];
  const results: Proposal[] = [];
  for (const [index, r] of thread.runs.entries()) {
    if (!r.review || r.status !== "done") continue;
    const end = thread.runs[index + 1]?.at ?? thread.messages.length;
    for (let at = r.at + 1; at < end; at++) {
      const message = thread.messages[at];
      if (message?.role !== "assistant") continue;
      const text = message.text.replaceAll("\r\n", "\n");
      let part = 0;
      for (const match of text.matchAll(
        /^\x60{3}(?:diff|patch)[ \t]*\n([\s\S]*?)^\x60{3}[ \t]*$/gm,
      )) {
        if (part >= 16) break;
        const patch = match[1]?.replace(/^(?:diff --git |index )[^\n]*\n/gm, "");
        if (!patch?.startsWith("--- a/") || patch.length > 96 * 1024) continue;
        const key = at + "." + part++;
        results.push({ key, at, patch, decision: thread.decisions[key] });
      }
    }
  }
  return results;
}

export function lastIncident(thread: Thread) {
  const last = thread.runs.at(-1);
  if (!last || last.acknowledged || last.status === "stopped" || last.status === "running") return;
  const task = last.task && thread.tasks.find((t) => t.id === last.task);
  if (task && (task.status === "blocked" || task.status === "review")) return;
  if (
    last.status === "failed" ||
    last.status === "interrupted" ||
    last.steps.some((s) => s.status === "failed" || s.status === "denied")
  )
    return last;
}

export function needsAcceptance(task: Thread["tasks"][number]) {
  return task.status === "review" || task.status === "blocked";
}

export function outstanding(thread: Thread, reviews = proposals(thread)) {
  return (
    reviews.filter((p) => !p.decision).length +
    thread.tasks.filter(needsAcceptance).length +
    Number(!!lastIncident(thread))
  );
}
