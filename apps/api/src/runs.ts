import { canTransition, isTerminal, type ErrorCode, type RunStatus } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { ownedRun, ownedTask } from "./access";
import type { Db, Tx } from "./db";
import { artifacts, runs } from "./db/schema";
import type { NotifyRun, PushRun } from "./push";

type Run = typeof runs.$inferSelect;
type Patch = Partial<
  Pick<
    Run,
    | "runnerId"
    | "branch"
    | "baseSha"
    | "headSha"
    | "mergedSha"
    | "summary"
    | "errorCode"
    | "dispatchDeadline"
    | "startedAt"
    | "finishedAt"
  >
>;

export async function transitionRun(
  tx: Tx,
  runId: string,
  from: RunStatus,
  to: RunStatus,
  patch: Patch = {},
  notify?: NotifyRun,
) {
  if (!canTransition(from, to)) throw new Error(`Illegal run transition ${from} -> ${to}`);
  const [updated] = await tx
    .update(runs)
    .set({
      ...patch,
      status: to,
      ...(isTerminal(to) ? { finishedAt: new Date() } : {}),
    })
    .where(and(eq(runs.id, runId), eq(runs.status, from)))
    .returning();
  if (updated && (to === "awaiting_review" || to === "failed")) {
    notify?.({ id: updated.id, taskId: updated.taskId, status: to });
  }
  return updated;
}

/** Forward successful transitions only after the enclosing transaction commits. */
export async function runTransaction<T>(
  db: Db,
  notify: NotifyRun,
  execute: (tx: Tx, collect: NotifyRun) => Promise<T>,
) {
  const pending: PushRun[] = [];
  const result = await db.transaction((tx) => execute(tx, (run) => pending.push(run)));
  for (const run of pending) notify(run);
  return result;
}

function conflict(
  code: Extract<ErrorCode, "invalid_run_transition" | "stale_head" | "truncated_diff_unconfirmed">,
): never {
  const codes = {
    invalid_run_transition: "INVALID_RUN_TRANSITION",
    stale_head: "STALE_HEAD",
    truncated_diff_unconfirmed: "TRUNCATED_DIFF_UNCONFIRMED",
  } as const;
  throw new ORPCError(codes[code], { status: 409, data: { code } });
}

export async function insertRun(
  tx: Tx,
  values: Pick<
    typeof runs.$inferInsert,
    "taskId" | "executor" | "model" | "parentRunId" | "feedback"
  >,
) {
  const [run] = await tx.insert(runs).values(values).returning();
  if (!run) throw new Error("Run creation did not return a row");
  return run;
}

export function createRun(
  db: Db,
  userId: string,
  input: { taskId: string; executor: string; model?: string },
) {
  return db.transaction(async (tx) => {
    const { task, workspaceId } = await ownedTask(tx, userId, input.taskId);
    return { run: await insertRun(tx, input), workspaceId, projectId: task.projectId };
  });
}

type RunAction =
  | { type: "cancel" }
  | { type: "approve"; headSha: string; confirmTruncated?: boolean }
  | { type: "reject"; feedback: string }
  | { type: "retry" };

export function actOnRun(db: Db, userId: string, runId: string, action: RunAction) {
  return db.transaction(async (tx) => {
    const {
      run,
      project: { id: projectId, workspaceId },
    } = await ownedRun(tx, userId, runId, true);
    const base = { taskId: run.taskId, executor: run.executor, model: run.model };
    if (action.type === "retry") {
      if (run.status !== "failed" && run.status !== "cancelled") conflict("invalid_run_transition");
      return {
        run: await insertRun(tx, { ...base, parentRunId: run.parentRunId, feedback: run.feedback }),
        workspaceId,
        projectId,
      };
    }
    const to =
      action.type === "cancel"
        ? run.status === "queued"
          ? "cancelled"
          : "cancelling"
        : action.type === "approve"
          ? "merging"
          : "rejected";
    if (!canTransition(run.status, to)) conflict("invalid_run_transition");
    if (action.type === "approve") {
      if (run.headSha !== action.headSha) conflict("stale_head");
      const [diff] = await tx
        .select({ truncated: artifacts.truncated })
        .from(artifacts)
        .where(and(eq(artifacts.runId, run.id), eq(artifacts.kind, "diff")));
      if (diff?.truncated && action.confirmTruncated !== true)
        conflict("truncated_diff_unconfirmed");
    }
    const updated = await transitionRun(tx, run.id, run.status, to, {
      errorCode: null,
      dispatchDeadline: null,
    });
    if (!updated) conflict("invalid_run_transition");
    if (action.type === "reject") {
      const next = await insertRun(tx, { ...base, parentRunId: run.id, feedback: action.feedback });
      return { run: next, workspaceId, projectId, parent: updated };
    }
    return { run: updated, workspaceId, projectId };
  });
}

export function runDto(run: Run) {
  const {
    ackedSeq: _ackedSeq,
    dispatchDeadline: _dispatchDeadline,
    createdAt,
    startedAt,
    finishedAt,
    ...fields
  } = run;
  return {
    ...fields,
    createdAt: createdAt.toISOString(),
    startedAt: startedAt?.toISOString() ?? null,
    finishedAt: finishedAt?.toISOString() ?? null,
  };
}
