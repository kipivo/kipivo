import { renderTaskBoard } from "./task-view.js";
import type { GoalContextInput, GoalContextSnapshot, GoalTaskItem } from "./types.js";

/**
 * Extracts a business-only snapshot so bookkeeping timestamps/metadata never cause noisy deltas.
 */
export function createGoalSnapshot(input: GoalContextInput): GoalContextSnapshot {
  const { goal, tasks, progress } = input;
  return {
    goalId: goal.goalId,
    revision: goal.revision,
    definition: {
      title: goal.title,
      kind: goal.kind,
      state: goal.state,
      domain: goal.domain,
      description: goal.description,
    },
    rules: [...goal.rules],
    doneWhen: [...goal.doneWhen],
    tasks: tasks.map((t) => ({
      ...t,
      doneWhen: [...t.doneWhen],
      blockedBy: [...t.blockedBy],
    })),
    progress: progress.map((p) => ({ ...p })),
  };
}

export function renderGoalFullSnapshot(snapshot: GoalContextSnapshot, nowMs: number): string {
  const lines: string[] = [
    `[Host Goal State: ${snapshot.definition.title} (${snapshot.goalId}, rev=${snapshot.revision})]`,
    `Kind: ${snapshot.definition.kind} | State: ${snapshot.definition.state} | Domain: ${snapshot.definition.domain ?? "(none)"}`,
    `Description: ${snapshot.definition.description ?? "(none)"}`,
  ];

  if (snapshot.rules.length > 0) {
    lines.push("", "Rules:");
    snapshot.rules.forEach((rule, idx) => lines.push(`${idx + 1}. ${rule}`));
  }

  if (snapshot.doneWhen.length > 0) {
    lines.push("", "Completion criteria:");
    snapshot.doneWhen.forEach((item, idx) => lines.push(`${idx + 1}. ${item}`));
  }

  lines.push("", renderTaskBoard(snapshot.tasks, nowMs));

  if (snapshot.progress.length > 0) {
    lines.push("", "Recent progress:");
    for (const p of snapshot.progress) {
      lines.push(
        `- [${p.progressId}] ${p.recordedAt} ${p.summary}${p.content ? `: ${p.content}` : ""}`,
      );
    }
  }

  return lines.join("\n");
}

/**
 * Computes a minimal model-facing business delta between two GoalContextSnapshots.
 * Returns null if only bookkeeping revisions changed with zero business differences.
 */
export function renderGoalDelta(
  previous: GoalContextSnapshot,
  current: GoalContextSnapshot,
): string | null {
  if (previous.goalId !== current.goalId) {
    return renderGoalFullSnapshot(current, Date.now());
  }

  const changes: string[] = [];

  // 1. Definition field diffs
  const defKeys = ["title", "kind", "state", "domain", "description"] as const;
  for (const key of defKeys) {
    if (previous.definition[key] !== current.definition[key]) {
      changes.push(
        `Set ${key}: ${current.definition[key] ?? "(none)"} (was: ${previous.definition[key] ?? "(none)"})`,
      );
    }
  }

  // 2. Ordered list diffs (rules & doneWhen)
  const rulesDiff = diffOrderedList("Rule", previous.rules, current.rules);
  if (rulesDiff.length > 0) changes.push(...rulesDiff);

  const doneDiff = diffOrderedList("Completion criterion", previous.doneWhen, current.doneWhen);
  if (doneDiff.length > 0) changes.push(...doneDiff);

  // 3. Task diffs keyed by taskId (including blockedBy changes even if task.revision didn't bump)
  const prevTasks = new Map(previous.tasks.map((t) => [t.taskId, t]));
  const currTasks = new Map(current.tasks.map((t) => [t.taskId, t]));

  for (const task of current.tasks) {
    const prev = prevTasks.get(task.taskId);
    if (!prev) {
      changes.push(
        `Task added [${task.taskId}] ${task.title} (${task.worker}, state=${task.state})`,
      );
      continue;
    }
    const fieldDiffs = diffTaskFields(prev, task);
    if (fieldDiffs.length > 0) {
      changes.push(
        `Task updated [${task.taskId}] (rev=${task.revision}): ${fieldDiffs.join("; ")}`,
      );
    }
  }
  for (const prev of previous.tasks) {
    if (!currTasks.has(prev.taskId)) {
      changes.push(
        `Task removed from open set [${prev.taskId}] ${prev.title} (do not infer completion without evidence)`,
      );
    }
  }

  // 4. Progress diffs keyed by progressId
  const prevProgress = new Map(previous.progress.map((p) => [p.progressId, p]));
  for (const entry of current.progress) {
    const prev = prevProgress.get(entry.progressId);
    if (!prev) {
      changes.push(`Progress added [${entry.progressId}] ${entry.recordedAt} ${entry.summary}`);
    } else if (prev.summary !== entry.summary || prev.content !== entry.content) {
      changes.push(`Progress corrected [${entry.progressId}] ${entry.summary}`);
    }
  }

  if (changes.length === 0) {
    return null;
  }

  return [
    `[Host Goal Delta: ${current.definition.title} (${current.goalId}, rev=${current.revision})]`,
    "Only changed fields/entries since the last acknowledged snapshot are listed:",
    ...changes.map((line) => `- ${line}`),
  ].join("\n");
}

function diffOrderedList(
  label: string,
  prev: readonly string[],
  curr: readonly string[],
): string[] {
  if (prev.length === curr.length && prev.every((v, i) => v === curr[i])) {
    return [];
  }
  if (curr.length === 0) {
    return [`Cleared all ${label.toLowerCase()} entries (was ${prev.length})`];
  }
  const out: string[] = [];
  const max = Math.max(prev.length, curr.length);
  for (let i = 0; i < max; i += 1) {
    const oldVal = prev[i];
    const newVal = curr[i];
    if (oldVal === newVal) continue;
    if (oldVal === undefined && newVal !== undefined) {
      out.push(`${label} #${i + 1} inserted: ${newVal}`);
    } else if (oldVal !== undefined && newVal === undefined) {
      out.push(`${label} #${i + 1} removed (was: ${oldVal})`);
    } else {
      out.push(`${label} #${i + 1} replaced: ${newVal} (was: ${oldVal})`);
    }
  }
  return out;
}

function diffTaskFields(prev: GoalTaskItem, curr: GoalTaskItem): string[] {
  const diffs: string[] = [];
  if (prev.title !== curr.title) diffs.push(`title="${curr.title}"`);
  if (prev.state !== curr.state) diffs.push(`state=${curr.state} (was ${prev.state})`);
  if (prev.worker !== curr.worker) diffs.push(`worker=${curr.worker}`);
  if (prev.description !== curr.description) diffs.push(`description updated`);
  if (prev.checkAt !== curr.checkAt) diffs.push(`checkAt=${curr.checkAt ?? "none"}`);
  if (prev.dueAt !== curr.dueAt) diffs.push(`dueAt=${curr.dueAt ?? "none"}`);
  if (prev.confirmationSummary !== curr.confirmationSummary) {
    diffs.push(`confirmation="${curr.confirmationSummary ?? "none"}"`);
  }
  if (prev.doneWhen.join("\n") !== curr.doneWhen.join("\n")) {
    diffs.push(`doneWhen=[${curr.doneWhen.join("; ")}]`);
  }
  if (prev.blockedBy.join(",") !== curr.blockedBy.join(",")) {
    diffs.push(`blockedBy=[${curr.blockedBy.join(", ")}]`);
  }
  return diffs;
}
