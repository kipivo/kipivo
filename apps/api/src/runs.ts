import { queueIssueWrite } from "./issues/sync";
import { checkRunEntitlement } from "./billing/entitlements";
import { canTransition, isTerminal, type ErrorCode, type RunStatus } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { requireMergeApproval } from "./bots/path-rules";
import { ownedRun, ownedTask } from "./access";
import { requireRunFlow } from "./runners/run-inputs";
import { recordSubagentResult } from "./coordination/subagent-results";
import { queueChannelApproval } from "./channels/outbox";
import type { Db, Tx } from "@kipivo/db/factory";
import { approvals, artifacts, messages, projects, runs } from "@kipivo/db/schema";
import type { NotifyRun, PushRun } from "./push";
import { requireMergeStrategy, writeRunFeedback, type InlineComments } from "./run-review";
import { persistRoutineReport, routineReportNotice } from "./routines/routine-report";
import { lockComputer } from "./sandbox/computers";
import { closeRunTakeovers } from "./sandbox/takeover-records";

type Run = typeof runs.$inferSelect;
type Patch = Partial<
  Pick<
    Run,
    | "runnerId"
    | "branch"
    | "baseSha"
    | "headSha"
    | "changedFiles"
    | "mergedSha"
    | "deliveryMode"
    | "mergeStrategy"
    | "checkpointSha"
    | "summary"
    | "errorCode"
    | "dispatchDeadline"
    | "startedAt"
    | "finishedAt"
    | "timings"
    | "issueTransitionRevision"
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
  if (to === "merging") {
    const [target] = await tx
      .select({ computerId: runs.sandboxComputerId })
      .from(runs)
      .where(and(eq(runs.id, runId), eq(runs.status, from)))
      .for("no key update");
    if (!target) return;
    if (target.computerId) await lockComputer(tx, target.computerId);
  }
  const { timings, ...fields } = patch;
  const [updated] = await tx
    .update(runs)
    .set({
      ...fields,
      ...(timings && { timings: sql`${JSON.stringify(timings)}::text::jsonb` }),
      status: to,
      ...(isTerminal(to) ? { finishedAt: new Date() } : {}),
    })
    .where(and(eq(runs.id, runId), eq(runs.status, from)))
    .returning();
  if (updated) await queueIssueWrite(tx, updated, to);
  if (updated && from === "running") {
    if (updated.sandboxComputerId) await closeRunTakeovers(tx, runId);
    const rejected = await tx
      .update(approvals)
      .set({ status: "rejected", decidedAt: new Date() })
      .where(
        and(
          eq(approvals.runId, runId),
          eq(approvals.status, "pending"),
          isNotNull(approvals.requestId),
        ),
      )
      .returning();
    for (const approval of rejected) await queueChannelApproval(tx, approval);
  }
  if (updated?.parentMessageId && isTerminal(to)) await recordSubagentResult(tx, updated);
  const routineReport =
    updated?.routineId && isTerminal(to) ? await persistRoutineReport(tx, updated) : undefined;
  if (
    updated &&
    !routineReport &&
    (to === "failed" ||
      (to === "completed" && from === "running") ||
      (to === "awaiting_review" && !updated.botId))
  ) {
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
    | "taskId"
    | "executor"
    | "flowMode"
    | "profile"
    | "model"
    | "parentRunId"
    | "feedback"
    | "botId"
    | "messageId"
    | "parentMessageId"
    | "subagentLabel"
    | "conflictResolution"
    | "dispatchSource"
    | "routineId"
    | "sandboxComputerId"
    | "preferredRunnerId"
  >,
) {
  if (values.sandboxComputerId) await lockComputer(tx, values.sandboxComputerId);
  await checkRunEntitlement(tx, values.taskId);
  const [run] = await tx.insert(runs).values(values).returning();
  if (!run) throw new Error("Run creation did not return a row");
  return run;
}

export function createRun(
  db: Db,
  userId: string,
  input: {
    taskId: string;
    executor: string;
    model?: string;
    flowMode?: Run["flowMode"];
    profile?: string;
  },
) {
  return db.transaction(async (tx) => {
    const { task, workspaceId } = await ownedTask(tx, userId, input.taskId);
    const [botRun] = await tx
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.taskId, task.id), isNotNull(runs.botId)))
      .limit(1);
    if (botRun) conflict("invalid_run_transition");
    await requireRunFlow(tx, { ...input, projectId: task.projectId });
    const [project] = await tx
      .select({ defaultModel: projects.defaultModel })
      .from(projects)
      .where(and(eq(projects.id, task.projectId), eq(projects.workspaceId, workspaceId)));
    const run = await insertRun(tx, {
      ...input,
      model: input.model ?? project?.defaultModel ?? undefined,
    });
    return { run, workspaceId, projectId: task.projectId };
  });
}

type RunAction =
  | { type: "cancel" }
  | {
      type: "approve";
      headSha: string;
      confirmTruncated?: boolean;
      deliveryMode?: Run["deliveryMode"];
    }
  | { type: "followUp"; feedback: string }
  | { type: "reject"; feedback?: string; inlineComments?: InlineComments }
  | { type: "resolveConflict" }
  | { type: "retry" };

export function actOnRun(db: Db, userId: string, runId: string, action: RunAction) {
  return db.transaction(async (tx) => {
    const {
      run,
      project: { id: projectId, workspaceId },
    } = await ownedRun(
      tx,
      userId,
      runId,
      true,
      action.type === "approve" ? "maintainer" : "member",
    );
    const base = {
      taskId: run.taskId,
      executor: run.executor,
      flowMode: run.flowMode,
      profile: run.profile,
      model: run.model,
      botId: run.botId,
      messageId: run.messageId,
      parentMessageId: run.parentMessageId,
      subagentLabel: run.subagentLabel,
      dispatchSource: run.dispatchSource,
      routineId: run.routineId,
      sandboxComputerId: run.sandboxComputerId,
      preferredRunnerId: run.preferredRunnerId,
    };
    if (action.type === "retry") {
      if (run.status !== "failed" && run.status !== "cancelled") conflict("invalid_run_transition");
      const next = await insertRun(tx, {
        ...base,
        conflictResolution: run.conflictResolution,
        parentRunId: run.parentRunId,
        feedback: run.feedback,
      });
      if (next.botId) await addFollowupCard(tx, next, projectId);
      return { run: next, workspaceId, projectId };
    }
    if (action.type === "followUp") {
      if (run.status !== "completed") conflict("invalid_run_transition");
      const next = await insertRun(tx, {
        ...base,
        preferredRunnerId: run.sandboxComputerId ? run.preferredRunnerId : run.runnerId,
        parentRunId: run.id,
        feedback: action.feedback,
      });
      if (next.botId) await addFollowupCard(tx, next, projectId);
      return { run: next, workspaceId, projectId };
    }
    if (action.type === "resolveConflict") {
      if (
        run.status !== "awaiting_review" ||
        run.errorCode !== "merge_conflict" ||
        !run.runnerId ||
        !run.headSha
      )
        conflict("invalid_run_transition");
      const [previous] = await tx
        .select()
        .from(runs)
        .where(
          and(
            eq(runs.parentRunId, run.id),
            eq(runs.conflictResolution, true),
            inArray(runs.status, [
              "queued",
              "dispatching",
              "running",
              "awaiting_review",
              "merging",
              "merged",
              "completed",
            ]),
          ),
        )
        .orderBy(desc(runs.id))
        .limit(1);
      if (previous) return { run: previous, workspaceId, projectId };
      const next = await insertRun(tx, {
        ...base,
        preferredRunnerId: run.sandboxComputerId ? run.preferredRunnerId : run.runnerId,
        dispatchSource: run.botId && run.dispatchSource !== "webhook" ? "user" : run.dispatchSource,
        conflictResolution: true,
        parentRunId: run.id,
        feedback: [
          `Resolve the merge conflict for reviewed Run ${run.id} at commit ${run.headSha}.`,
          "Start from the latest project default branch, reapply the reviewed changes, and reconcile them with newer changes.",
          "Leave the resolved changes in this isolated worktree, rerun the configured repository checks, and submit for human review.",
        ].join("\n"),
      });
      if (next.botId) await addFollowupCard(tx, next, projectId);
      return { run: next, workspaceId, projectId };
    }
    const keepBranch = action.type === "approve" && action.deliveryMode === "keep_branch";
    const to =
      action.type === "cancel"
        ? run.status === "queued"
          ? "cancelled"
          : "cancelling"
        : action.type === "approve"
          ? keepBranch
            ? "completed"
            : "merging"
          : "rejected";
    if (!canTransition(run.status, to)) conflict("invalid_run_transition");
    if (run.botId && (action.type === "approve" || action.type === "reject")) {
      conflict("invalid_run_transition");
    }
    if (action.type === "approve") {
      await requireMergeApproval(tx, { run, projectId, workspaceId }, userId);
      await validateMerge(tx, run, action);
    }
    const mergeStrategy =
      to === "merging" ? await requireMergeStrategy(tx, run, projectId) : undefined;
    const updated = await transitionRun(tx, run.id, run.status, to, {
      errorCode: null,
      dispatchDeadline: null,
      ...(keepBranch ? { deliveryMode: "keep_branch" as const } : {}),
      ...(mergeStrategy ? { mergeStrategy } : {}),
    });
    if (!updated) conflict("invalid_run_transition");
    if (action.type === "cancel" && to === "cancelled" && run.parentMessageId) {
      const closed = await tx
        .update(approvals)
        .set({ status: "rejected", decidedAt: new Date(), decidedBy: userId })
        .where(
          and(
            eq(approvals.runId, run.id),
            eq(approvals.kind, "external_action"),
            eq(approvals.status, "pending"),
          ),
        )
        .returning();
      for (const approval of closed) await queueChannelApproval(tx, approval);
    }
    if (action.type === "reject") {
      const feedback = await writeRunFeedback(
        tx,
        run.id,
        userId,
        action.feedback,
        action.inlineComments,
      );
      const next = await insertRun(tx, {
        ...base,
        preferredRunnerId: run.sandboxComputerId ? run.preferredRunnerId : run.runnerId,
        parentRunId: run.id,
        feedback,
      });
      return { run: next, workspaceId, projectId, parent: updated };
    }
    const routineReport = isTerminal(to)
      ? await routineReportNotice(tx, updated, workspaceId)
      : undefined;
    return { run: updated, workspaceId, projectId, routineReport };
  });
}

export async function validateMerge(
  tx: Tx,
  run: Run,
  action: { headSha: string; confirmTruncated?: boolean },
) {
  if (run.headSha !== action.headSha) conflict("stale_head");
  const [diff] = await tx
    .select({ truncated: artifacts.truncated })
    .from(artifacts)
    .where(and(eq(artifacts.runId, run.id), eq(artifacts.kind, "diff")));
  if (diff?.truncated && action.confirmTruncated !== true) conflict("truncated_diff_unconfirmed");
}

async function addFollowupCard(tx: Tx, run: Run, projectId: string) {
  if (!run.botId) return;
  await tx.insert(messages).values({
    botId: run.botId,
    runId: run.id,
    projectId,
    role: "system",
    kind: "run_card",
    content: "Follow-up run",
  });
}

export async function retryRejectedBotRun(tx: Tx, run: Run, projectId: string, feedback: string) {
  const next = await insertRun(tx, {
    taskId: run.taskId,
    executor: run.executor,
    flowMode: run.flowMode,
    profile: run.profile,
    model: run.model,
    botId: run.botId,
    messageId: run.messageId,
    parentMessageId: run.parentMessageId,
    subagentLabel: run.subagentLabel,
    dispatchSource: run.dispatchSource,
    routineId: run.routineId,
    sandboxComputerId: run.sandboxComputerId,
    preferredRunnerId: run.sandboxComputerId ? run.preferredRunnerId : run.runnerId,
    parentRunId: run.id,
    feedback,
  });
  await addFollowupCard(tx, next, projectId);
  return next;
}

export function runDto(run: Run) {
  const {
    dispatchSource: _dispatchSource,
    ackedSeq: _ackedSeq,
    dispatchDeadline: _dispatchDeadline,
    changedFiles: _changedFiles,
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
