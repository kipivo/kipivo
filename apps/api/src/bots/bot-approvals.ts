import { pendingIssueTransition } from "../issues/sync";
import { mergePathPolicy, mergeTarget, requireMergeApproval } from "./path-rules";
import { isDeepStrictEqual } from "node:util";
import type { RpcInput, RunnerMessage } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, count, desc, eq, lt, inArray, lte, sql } from "drizzle-orm";
import { ownedBot, requireWorkspaceAccess, ownedRun, runInWorkspace } from "../access";
import {
  lockApprovalPolicy,
  matchApprovalRule,
  normalizeTarget,
  putApprovalRule,
} from "./approval-rules";
import { addBotMessage, type BotServices } from "./bots";
import { queueChannelApproval } from "../channels/outbox";
import { applyApprovedCloudDispatch } from "./cloud-dispatch";
import { settleSubagentDispatch } from "./cloud-subagents";
import type { Db, Tx } from "@kipivo/db/factory";
import { approvals, artifacts, bots, projects, runs } from "@kipivo/db/schema";
import { audit } from "../observability";
import { routineReportNotice, type RoutineReportNotice } from "../routines/routine-report";
import { projectMergeSettings, requireMergeStrategy, writeRunFeedback } from "../run-review";
import { retryRejectedBotRun, transitionRun, validateMerge } from "../runs";

const unattendedTtlMs = 30 * 60_000;
type Approval = typeof approvals.$inferSelect;
type Run = typeof runs.$inferSelect;
type ApprovalContext = { run: Run; projectId: string; workspaceId: string };
export type ApprovalDecision = "approve" | "reject";

export function approvalDto({
  requestId: _requestId,
  terminalConcurrent: _terminalConcurrent,
  terminalClaimedAt: _terminalClaimedAt,
  expiresAt,
  decidedAt,
  ...row
}: Approval) {
  return {
    ...row,
    expiresAt: expiresAt?.toISOString() ?? null,
    decidedAt: decidedAt?.toISOString() ?? null,
  };
}

async function policy(
  tx: Tx,
  { run, workspaceId, projectId }: ApprovalContext,
  target: Approval["payload"]["target"],
  assess?: () => Promise<boolean>,
) {
  await lockApprovalPolicy(tx, workspaceId);
  const rule = await matchApprovalRule(tx, workspaceId, target);
  if (rule === "block") return "rejected";
  if (run.dispatchSource === "webhook") return "pending";
  const [project] = await tx
    .select({ mode: projects.defaultApprovalMode })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)));
  const [bot] = run.botId
    ? await tx
        .select({ mode: bots.approvalMode })
        .from(bots)
        .where(and(eq(bots.id, run.botId), eq(bots.workspaceId, workspaceId)))
    : [];
  if (run.botId && !bot) return "rejected";
  const mode = project?.mode ?? bot?.mode ?? "ask";
  if (rule === "allow" || (mode === "never" && (run.botId || target.value !== mergeTarget.value)))
    return "approved";
  if (
    mode === "auto" &&
    assess &&
    (!run.dispatchSource || run.dispatchSource === "user") &&
    (await assess())
  ) {
    audit("approval_auto_allowed", {
      workspace_id: workspaceId,
      run_id: run.id,
      reason: "user_intent_matched",
    });
    return "approved";
  }
  return "pending";
}

async function createApproval(
  tx: Tx,
  { run, workspaceId, projectId }: ApprovalContext,
  values: Pick<Approval, "kind" | "payload" | "status"> &
    Pick<typeof approvals.$inferInsert, "requestId">,
) {
  const now = new Date();
  const pending = values.status === "pending";
  const [approval] = await tx
    .insert(approvals)
    .values({
      ...values,
      workspaceId,
      botId: run.botId,
      runId: run.id,
      payload: sql`${JSON.stringify(values.payload)}::text::jsonb`,
      expiresAt:
        pending && run.dispatchSource !== "user" ? new Date(now.getTime() + unattendedTtlMs) : null,
      decidedAt: pending ? null : now,
    })
    .returning();
  if (!approval) throw new Error("Approval creation did not return a row");
  if (run.botId)
    await addBotMessage(tx, {
      botId: run.botId,
      runId: run.id,
      projectId,
      approvalId: approval.id,
      role: "system",
      kind: "approval_card",
      content: "",
    });
  if (pending) await queueChannelApproval(tx, approval);
  return approval;
}

/** Called with the run locked after entering awaiting_review. */
export async function openMergeApproval(tx: Tx, context: ApprovalContext, isRetry = false) {
  const { run } = context;
  if (!run.botId || !run.headSha) return;
  const [diff] = await tx
    .select({ truncated: artifacts.truncated })
    .from(artifacts)
    .where(and(eq(artifacts.runId, run.id), eq(artifacts.kind, "diff")));
  const mode = await policy(tx, context, mergeTarget);
  const path = await mergePathPolicy(tx, context);
  const settings =
    mode === "approved" ? await projectMergeSettings(tx, run, context.projectId) : undefined;
  const manual =
    path?.manual || run.conflictResolution || run.errorCode === "merge_strategy_unsupported";
  const status =
    mode !== "rejected" &&
    (manual ||
      (mode === "approved" && (!diff || diff.truncated || isRetry || !settings?.supported)))
      ? "pending"
      : mode;
  const issueTransition =
    status === "pending" && run.dispatchSource === "webhook"
      ? await pendingIssueTransition(tx, run.taskId)
      : undefined;
  const approval = await createApproval(tx, context, {
    kind: "merge_diff",
    status,
    payload: {
      target: mergeTarget,
      headSha: run.headSha,
      requiresTruncationConfirmation: diff?.truncated ?? false,
      ...(issueTransition && { issueTransition }),
      ...(path && { minApproverRole: path.role }),
    },
  });
  if (status === "approved" && settings)
    await transitionRun(tx, run.id, "awaiting_review", "merging", {
      mergeStrategy: settings.strategy,
    });
  if (status === "rejected") await transitionRun(tx, run.id, "awaiting_review", "rejected");
  return approval;
}

export async function recordApprovalRequest(
  tx: Tx,
  context: ApprovalContext,
  request: Extract<RunnerMessage, { type: "run.approval_request" }>,
  interactive = false,
  assess?: () => Promise<boolean>,
) {
  const target = normalizeTarget(request.target);
  const payload: Approval["payload"] = {
    target,
    ...(request.description !== undefined && { description: request.description }),
    ...(request.context !== undefined && { context: request.context }),
    ...(request.patch_preview !== undefined && { patchPreview: request.patch_preview }),
    ...(request.patch_truncated !== undefined && { patchTruncated: request.patch_truncated }),
    ...(request.patch_truncated && { requiresTruncationConfirmation: true }),
    ...(request.questions && { questions: request.questions }),
    ...(request.plan_markdown && { planMarkdown: request.plan_markdown }),
    ...(interactive && { acceptsNote: true }),
  };
  const [previous] = await tx
    .select()
    .from(approvals)
    .where(and(eq(approvals.runId, context.run.id), eq(approvals.requestId, request.request_id)));
  if (previous) {
    if (
      previous.kind !== request.kind ||
      previous.payload.target.kind !== target.kind ||
      previous.payload.target.value !== target.value ||
      (interactive && !isDeepStrictEqual(previous.payload, payload))
    ) {
      return { decision: "reject" } as const;
    }
    if (previous.status === "pending" && previous.expiresAt && previous.expiresAt <= new Date()) {
      const expired = await expireApproval(tx, previous, context.run, context.projectId);
      return { decision: "reject", changed: expired?.approval } as const;
    }
    if (previous.status === "pending") return {};
    await lockApprovalPolicy(tx, context.workspaceId);
    const blocked = (await matchApprovalRule(tx, context.workspaceId, target)) === "block";
    return {
      decision:
        previous.status === "approved" && (!blocked || requiresAnswer(previous))
          ? "approve"
          : "reject",
      note: previous.note ?? undefined,
      answers: previous.answers ?? undefined,
    } as const;
  }
  let policyStatus: Approval["status"] = "pending";
  if (!requiresAnswer(request)) {
    const [activity] = await tx
      .select({
        total: count(),
        repeated:
          sql<number>`count(*) filter (where ${approvals.payload}->'target'->>'kind' = ${target.kind}
        and ${approvals.payload}->'target'->>'value' = ${target.value})`.mapWith(Number),
      })
      .from(approvals)
      .where(
        and(
          eq(approvals.runId, context.run.id),
          inArray(approvals.kind, ["shell_command", "external_action"]),
        ),
      );
    policyStatus =
      activity && (activity.total >= 12 || activity.repeated >= 2)
        ? "rejected"
        : await policy(tx, context, target, request.patch_truncated ? undefined : assess);
  }
  const status = request.patch_truncated && policyStatus === "approved" ? "pending" : policyStatus;
  const approval = await createApproval(tx, context, {
    requestId: request.request_id,
    kind: request.kind,
    status,
    payload,
  });
  const decision: ApprovalDecision | undefined =
    status === "pending" ? undefined : status === "approved" ? "approve" : "reject";
  return { decision, changed: approval, created: approval };
}

async function ownedApproval(db: Db | Tx, userId: string, id: string) {
  const [approval] = await db.select().from(approvals).where(eq(approvals.id, id));
  if (!approval) throw new ORPCError("NOT_FOUND");
  await requireWorkspaceAccess(db, userId, approval.workspaceId);
  return approval;
}

export async function getApproval(db: Db, userId: string, id: string) {
  return approvalDto(await ownedApproval(db, userId, id));
}

export async function listApprovals(db: Db, userId: string, botId: string) {
  await ownedBot(db, userId, botId);
  const rows = await db
    .select()
    .from(approvals)
    .where(eq(approvals.botId, botId))
    .orderBy(desc(approvals.id));
  return rows.map(approvalDto);
}

export async function listWorkspaceApprovals(
  db: Db,
  userId: string,
  { workspaceId, pending, before }: RpcInput["approvals"]["listWorkspace"],
) {
  await requireWorkspaceAccess(db, userId, workspaceId);
  const rows = await db
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.workspaceId, workspaceId),
        pending ? eq(approvals.status, "pending") : undefined,
        before ? lt(approvals.id, before) : undefined,
      ),
    )
    .orderBy(desc(approvals.id))
    .limit(100);
  return rows.map(approvalDto);
}

export async function listRunApprovals(db: Db, userId: string, runId: string) {
  await ownedRun(db, userId, runId);
  const rows = await db
    .select()
    .from(approvals)
    .where(eq(approvals.runId, runId))
    .orderBy(desc(approvals.id));
  return rows.map(approvalDto);
}

export function requiresAnswer({ kind }: Pick<Approval, "kind">) {
  return kind === "agent_question" || kind === "plan_review";
}

function validateInteraction(
  approval: Approval,
  input: RpcInput["approvals"]["decide"],
  allow: boolean,
) {
  if (input.addAllow && requiresAnswer(approval)) throw new ORPCError("BAD_REQUEST");
  if (
    input.note &&
    (approval.kind === "agent_question" ||
      (approval.kind !== "plan_review" &&
        (allow || !approval.requestId || !approval.payload.acceptsNote)))
  )
    throw new ORPCError("BAD_REQUEST");
  if (approval.kind === "plan_review" && approval.source === "run" && !allow && !input.note)
    throw new ORPCError("BAD_REQUEST");
  if (
    allow &&
    approval.requestId &&
    approval.payload.requiresTruncationConfirmation &&
    !input.confirmTruncated
  )
    throw new ORPCError("TRUNCATED_DIFF_UNCONFIRMED", {
      status: 409,
      data: { code: "truncated_diff_unconfirmed" },
    });
  const questions = approval.payload.questions;
  if (!allow || approval.kind !== "agent_question" || !questions) {
    if (input.answers) throw new ORPCError("BAD_REQUEST");
    return;
  }
  if (!input.answers || Object.keys(input.answers).length !== questions.length)
    throw new ORPCError("BAD_REQUEST");
  for (const question of questions) {
    const answer = Object.hasOwn(input.answers, question.id)
      ? input.answers[question.id]
      : undefined;
    if (
      !answer ||
      (typeof answer === "string" && question.allowCustom === false) ||
      (Array.isArray(answer) &&
        (new Set(answer).size !== answer.length ||
          (!question.multiSelect && answer.length !== 1) ||
          answer.some((option) => !question.options.some(({ id }) => option === id))))
    )
      throw new ORPCError("BAD_REQUEST");
  }
}

type Action = {
  approval: Approval;
  run?: Run;
  next?: Run;
  projectId?: string;
  routineReport?: RoutineReportNotice;
  approvedExternal?: boolean;
  decisionRecorded?: boolean;
};

async function writeDecision(
  tx: Tx,
  approval: Approval,
  status: Approval["status"],
  userId?: string,
  detail?: Pick<RpcInput["approvals"]["decide"], "note" | "answers">,
) {
  const [updated] = await tx
    .update(approvals)
    .set({
      status,
      decidedBy: userId ?? null,
      decidedAt: new Date(),
      note: detail?.note ?? null,
      answers: detail?.answers ? sql`${JSON.stringify(detail.answers)}::text::jsonb` : null,
    })
    .where(and(eq(approvals.id, approval.id), eq(approvals.status, "pending")))
    .returning();
  if (updated) await queueChannelApproval(tx, updated);
  return updated;
}

async function expireApproval(tx: Tx, approval: Approval, run?: Run, projectId?: string) {
  const expired = await writeDecision(tx, approval, "expired");
  if (!expired) return;
  await settleSubagentDispatch(tx, approval, run, false);
  const rejected =
    approval.kind === "merge_diff" && run?.status === "awaiting_review"
      ? await transitionRun(tx, run.id, "awaiting_review", "rejected")
      : undefined;
  if (approval.botId)
    await addBotMessage(tx, {
      botId: approval.botId,
      runId: approval.runId,
      projectId,
      approvalId: approval.id,
      role: "system",
      kind: "text",
      content: "Approval expired.",
    });
  const routineReport = rejected
    ? await routineReportNotice(tx, rejected, approval.workspaceId)
    : undefined;
  return { approval: expired, routineReport };
}

export async function decideApproval(
  services: BotServices,
  userId: string,
  input: RpcInput["approvals"]["decide"],
  options?: { beforeDecision?: (tx: Tx) => Promise<void>; shortcut?: boolean },
) {
  const action = await services.db.transaction(async (tx): Promise<Action> => {
    await options?.beforeDecision?.(tx);
    const found = await ownedApproval(tx, userId, input.approvalId);
    // Follow the same order as runner messages and expiry: run, then approval, then policy.
    const row = found.runId
      ? await runInWorkspace(tx, found.workspaceId, found.runId, true)
      : undefined;
    const minimum =
      !options?.shortcut && found.kind === "merge_diff" && input.decision === "reject"
        ? "member"
        : "maintainer";
    await requireWorkspaceAccess(tx, userId, found.workspaceId, minimum, true);
    const run = row?.run;
    let projectId = row?.project.id;
    const [approval] = await tx
      .select()
      .from(approvals)
      .where(eq(approvals.id, found.id))
      .for("update");
    if (!approval) throw new ORPCError("NOT_FOUND");
    if (approval.kind === "human_takeover") throw new ORPCError("CONFLICT");
    if (
      options?.shortcut &&
      (approval.payload.requiresTruncationConfirmation ||
        approval.payload.patchTruncated ||
        approval.kind === "agent_question")
    )
      throw new ORPCError("CONFLICT");
    if (options?.shortcut && approval.status !== "pending") throw new ORPCError("CONFLICT");
    if (approval.status !== "pending") return { approval };
    await lockApprovalPolicy(tx, approval.workspaceId);
    if (approval.expiresAt && approval.expiresAt <= new Date()) {
      const expired = await expireApproval(tx, approval, run, projectId);
      if (!expired) throw new ORPCError("CONFLICT");
      return { ...expired, run, projectId };
    }
    let allow =
      input.decision === "approve" &&
      (requiresAnswer(approval) ||
        (await matchApprovalRule(tx, approval.workspaceId, approval.payload.target)) !== "block");
    validateInteraction(approval, input, allow);
    let actedOn = run;
    let next: Run | undefined;
    let routineReport: RoutineReportNotice | undefined;
    if (approval.kind === "merge_diff") {
      if (!run || !projectId || run.status !== "awaiting_review" || !approval.payload.headSha)
        throw new ORPCError("CONFLICT");
      if (allow) {
        await requireMergeApproval(
          tx,
          { run, projectId, workspaceId: approval.workspaceId },
          userId,
        );
        await validateMerge(tx, run, {
          headSha: approval.payload.headSha,
          confirmTruncated: input.confirmTruncated,
        });
      }
      const keepBranch = allow && input.deliveryMode === "keep_branch";
      const mergeStrategy =
        allow && !keepBranch ? await requireMergeStrategy(tx, run, projectId) : undefined;
      const currentIssue =
        !options?.shortcut && input.confirmIssueTransition && allow && !keepBranch
          ? await pendingIssueTransition(tx, run.taskId)
          : undefined;
      if (
        input.confirmIssueTransition &&
        (!currentIssue || currentIssue.revision !== approval.payload.issueTransition?.revision)
      )
        throw new ORPCError("CONFLICT");
      const reviewed = await transitionRun(
        tx,
        run.id,
        "awaiting_review",
        allow ? (keepBranch ? "completed" : "merging") : "rejected",
        {
          errorCode: null,
          dispatchDeadline: null,
          ...(keepBranch ? { deliveryMode: "keep_branch" as const } : {}),
          ...(mergeStrategy ? { mergeStrategy } : {}),
          issueTransitionRevision: currentIssue?.revision ?? null,
        },
      );
      if (reviewed) actedOn = reviewed;
      if (reviewed?.status === "rejected" || reviewed?.status === "completed")
        routineReport = await routineReportNotice(tx, reviewed, approval.workspaceId);
      if (input.decision === "reject" && (input.feedback || input.inlineComments?.length)) {
        const feedback = await writeRunFeedback(
          tx,
          run.id,
          userId,
          input.feedback,
          input.inlineComments,
        );
        next = await retryRejectedBotRun(tx, run, projectId, feedback);
      }
    }
    if (approval.source === "run" && approval.requestId && run?.status !== "running")
      throw new ORPCError("CONFLICT");
    const subagent = await settleSubagentDispatch(tx, approval, run, allow);
    if (subagent) {
      allow = subagent.approved;
      if (subagent.approved) next = subagent.run;
    }
    const updated = await writeDecision(
      tx,
      approval,
      allow ? "approved" : "rejected",
      userId,
      input,
    );
    if (!updated) throw new ORPCError("CONFLICT");
    if (allow && !subagent && approval.kind === "external_action" && !approval.requestId) {
      const dispatched = await applyApprovedCloudDispatch(tx, approval.id, approval.workspaceId);
      if (dispatched) {
        next = dispatched.run;
        projectId = dispatched.projectId;
      }
    }
    if (input.addBlock) {
      if (input.decision !== "reject" || requiresAnswer(approval))
        throw new ORPCError("BAD_REQUEST");
      await requireWorkspaceAccess(tx, userId, approval.workspaceId, "maintainer", true);
      await putApprovalRule(tx, {
        workspaceId: approval.workspaceId,
        target: updated.payload.target,
        effect: "block",
      });
    }
    if (allow && input.addAllow) {
      await putApprovalRule(tx, {
        workspaceId: approval.workspaceId,
        target: updated.payload.target,
        effect: "allow",
      });
    }
    return {
      approval: updated,
      run: actedOn,
      next,
      projectId,
      routineReport,
      decisionRecorded: true,
      approvedExternal:
        allow && !subagent && approval.kind === "external_action" && !approval.requestId,
    };
  });
  if (action.decisionRecorded)
    audit(`approval_${action.approval.status}`, {
      user_id: userId,
      workspace_id: action.approval.workspaceId,
      run_id: action.approval.runId,
      approval_id: action.approval.id,
    });
  if (action.run?.status === "rejected" && action.next) services.refineSuggestions?.(action.run.id);
  await publishApprovalAction(services, action);
  if (action.approvedExternal) await services.integrationActions?.approve(action.approval);
  return approvalDto(action.approval);
}

export async function publishApprovalAction(
  { realtime, gateway }: BotServices,
  { approval, run, next, projectId, routineReport }: Action,
) {
  gateway.flushChannels?.();
  if (routineReport) gateway.notifyRoutineReport?.(routineReport);
  await realtime.changed(approval.workspaceId, approval.runId ?? undefined);
  if (run && approval.kind === "merge_diff") gateway.progress?.(run.id);
  if (run?.runnerId) {
    if (approval.requestId) await gateway.approvalDecision(run.runnerId, approval.id);
    else if (
      approval.kind === "merge_diff" &&
      run.status === "merging" &&
      approval.status === "approved"
    ) {
      if (projectId && run.sandboxComputerId) await gateway.wakeRun(projectId, run);
      else await gateway.wake(run.runnerId);
    } else if (approval.kind === "merge_diff") await gateway.cleanup(run.runnerId, run.id);
  }
  if (next && projectId) await gateway.wakeRun(projectId, next);
}

export async function expireDueApprovals(db: Db) {
  const dueAt = new Date();
  const due = await db
    .select({ id: approvals.id, workspaceId: approvals.workspaceId, runId: approvals.runId })
    .from(approvals)
    .where(and(eq(approvals.status, "pending"), lte(approvals.expiresAt, dueAt)))
    .orderBy(approvals.expiresAt, approvals.id)
    .limit(100);
  const actions: Action[] = [];
  for (const item of due) {
    const action = await db.transaction(async (tx) => {
      const row = item.runId
        ? await runInWorkspace(tx, item.workspaceId, item.runId, true)
        : undefined;
      if (item.runId && !row) return;
      const [approval] = await tx
        .select()
        .from(approvals)
        .where(
          and(
            eq(approvals.id, item.id),
            eq(approvals.status, "pending"),
            lte(approvals.expiresAt, dueAt),
          ),
        )
        .for("update", { skipLocked: true });
      if (!approval) return;
      const expired = await expireApproval(tx, approval, row?.run, row?.project.id);
      if (expired) return { ...expired, run: row?.run, projectId: row?.project.id };
    });
    if (action) actions.push(action);
  }
  return actions;
}
