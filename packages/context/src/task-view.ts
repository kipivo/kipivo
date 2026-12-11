import type { GoalTaskItem } from "./types.js";

export type TaskBucketId =
  | "overdue_due"
  | "overdue_check"
  | "due_today"
  | "check_today"
  | "within_3d"
  | "later";

export const TASK_BUCKET_ORDER: readonly TaskBucketId[] = [
  "overdue_due",
  "overdue_check",
  "due_today",
  "check_today",
  "within_3d",
  "later",
];

export const TASK_BUCKET_LABELS: Readonly<Record<TaskBucketId, string>> = {
  overdue_due: "Overdue deadline",
  overdue_check: "Overdue checkpoint",
  due_today: "Due today",
  check_today: "Check today",
  within_3d: "Within 3 days",
  later: "Later",
};

const MS_PER_DAY = 24 * 60 * 60_000;
const LONG_OVERDUE_DAYS = 14;
const FULL_DETAIL_LIMIT = 15;
const COMPACT_DETAIL_LIMIT = 40;

export interface BucketedTaskEntry {
  bucket: TaskBucketId;
  task: GoalTaskItem;
  sortTs: number;
}

export interface PreparedTaskDisplay {
  openCount: number;
  humanCount: number;
  visible: BucketedTaskEntry[];
  longOverdueCount: number;
}

function parseIsoMs(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function classifyTaskBucket(task: GoalTaskItem, nowMs: number): TaskBucketId {
  const dueMs = parseIsoMs(task.dueAt);
  const checkMs = parseIsoMs(task.checkAt);
  const endOfToday = nowMs + MS_PER_DAY;
  const threeDays = nowMs + 3 * MS_PER_DAY;

  if (dueMs !== null && dueMs < nowMs) return "overdue_due";
  if (checkMs !== null && checkMs < nowMs) return "overdue_check";
  if (dueMs !== null && dueMs <= endOfToday) return "due_today";
  if (checkMs !== null && checkMs <= endOfToday) return "check_today";
  if ((dueMs !== null && dueMs <= threeDays) || (checkMs !== null && checkMs <= threeDays)) {
    return "within_3d";
  }
  return "later";
}

export function prepareTaskDisplay(
  tasks: readonly GoalTaskItem[],
  nowMs: number,
): PreparedTaskDisplay {
  // Active tasks include open, in_progress, and awaiting_confirmation (never drop awaiting_confirmation).
  const active = tasks.filter((t) => t.state !== "done" && t.state !== "cancelled");
  const humanCount = active.filter((t) => t.worker === "human").length;

  const visible: BucketedTaskEntry[] = [];
  let longOverdueCount = 0;

  for (const task of active) {
    const dueMs = parseIsoMs(task.dueAt);
    const checkMs = parseIsoMs(task.checkAt);
    if (dueMs !== null && nowMs - dueMs > LONG_OVERDUE_DAYS * MS_PER_DAY) {
      longOverdueCount += 1;
      continue;
    }
    const bucket = classifyTaskBucket(task, nowMs);
    const sortTs = Math.min(dueMs ?? Number.MAX_SAFE_INTEGER, checkMs ?? Number.MAX_SAFE_INTEGER);
    visible.push({ bucket, task, sortTs });
  }

  // Within each bucket: human tasks first, then earliest deadline/check first, then taskId.
  visible.sort((a, b) => {
    const bucketDiff = TASK_BUCKET_ORDER.indexOf(a.bucket) - TASK_BUCKET_ORDER.indexOf(b.bucket);
    if (bucketDiff !== 0) return bucketDiff;
    if (a.task.worker !== b.task.worker) {
      return a.task.worker === "human" ? -1 : 1;
    }
    if (a.sortTs !== b.sortTs) return a.sortTs - b.sortTs;
    return a.task.taskId.localeCompare(b.task.taskId);
  });

  return {
    openCount: active.length,
    humanCount,
    visible,
    longOverdueCount,
  };
}

export function renderTaskBoard(tasks: readonly GoalTaskItem[], nowMs: number): string {
  const prepared = prepareTaskDisplay(tasks, nowMs);
  if (prepared.openCount === 0) {
    return "Open tasks:\n(none)";
  }

  const lines: string[] = [
    `${prepared.openCount} open tasks (human-owned: ${prepared.humanCount}, agent-owned: ${prepared.openCount - prepared.humanCount}).`,
  ];

  let renderIdx = 0;
  for (const bucket of TASK_BUCKET_ORDER) {
    const group = prepared.visible.filter((entry) => entry.bucket === bucket);
    if (group.length === 0) continue;
    lines.push("", `${TASK_BUCKET_LABELS[bucket]}:`);
    for (const { task } of group) {
      lines.push(renderTaskLine(task, renderIdx));
      renderIdx += 1;
    }
  }

  if (prepared.longOverdueCount > 0) {
    lines.push(
      "",
      `Note: ${prepared.longOverdueCount} task(s) are overdue by more than ${LONG_OVERDUE_DAYS} days and omitted from detailed display. Consider cleaning up or merging stale tasks.`,
    );
  }
  if (prepared.openCount > COMPACT_DETAIL_LIMIT) {
    lines.push(
      `Note: Task list is large (${prepared.openCount} active); later entries are abbreviated to IDs.`,
    );
  }

  return lines.join("\n");
}

function renderTaskLine(task: GoalTaskItem, index: number): string {
  const workerTag = task.worker === "human" ? "human" : "agent";
  const timeBits: string[] = [];
  if (task.checkAt) timeBits.push(`check=${task.checkAt}`);
  if (task.dueAt) timeBits.push(`due=${task.dueAt}`);
  const timeSuffix = timeBits.length > 0 ? ` [${timeBits.join(", ")}]` : "";

  if (index >= COMPACT_DETAIL_LIMIT) {
    return `- [${task.taskId}] (${workerTag}, ${task.state})`;
  }
  if (index >= FULL_DETAIL_LIMIT) {
    return `- [${task.taskId}] ${task.title} (${workerTag}, ${task.state})${timeSuffix}`;
  }

  const parts = [
    `- [${task.taskId}] ${task.title} (${workerTag}, state=${task.state}, rev=${task.revision})${timeSuffix}`,
  ];
  if (task.state === "awaiting_confirmation" && task.confirmationSummary) {
    parts.push(`  Awaiting confirmation: ${task.confirmationSummary}`);
  }
  if (task.description) {
    const desc =
      task.description.length > 200 ? `${task.description.slice(0, 197)}...` : task.description;
    parts.push(`  ${desc}`);
  }
  if (task.doneWhen.length > 0) {
    parts.push(`  Done when: ${task.doneWhen.join("; ")}`);
  }
  if (task.blockedBy.length > 0) {
    parts.push(`  Blocked by: ${task.blockedBy.join(", ")}`);
  }
  return parts.join("\n");
}
