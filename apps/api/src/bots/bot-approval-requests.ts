import type { Tx } from "@kipivo/db/factory";
import { approvals, artifacts, bots, projects } from "@kipivo/db/schema";
import type { RunnerMessage } from "@kipivo/protocol";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { queueChannelApproval } from "../channels/outbox";
import { pendingIssueTransition } from "../issues/sync";
import { audit } from "../observability";
import { projectMergeSettings } from "../run-review";
import { transitionRun } from "../runs";
import { lockApprovalPolicy, matchApprovalRule, normalizeTarget } from "./approval-rules";
import { expireApproval } from "./bot-approval-decisions";
import { requiresAnswer, type Approval, type Run } from "./bot-approval-records";
import { addBotMessage } from "./bots";
import { mergePathPolicy, mergeTarget } from "./path-rules";

const unattendedTtlMs = 30 * 60_000;
type ApprovalContext = { run: Run; projectId: string; workspaceId: string };
type ApprovalDecision = "approve" | "reject";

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
