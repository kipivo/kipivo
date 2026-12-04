import { prompt } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { BotDispatchResult } from "@kipivo/agent-runtime";
import { lockApprovalPolicy, matchApprovalRule } from "./approval-rules";
import { addBotMessage } from "./bots";
import { queueChannelApproval } from "../channels/outbox";
import type { Tx } from "@kipivo/db/factory";
import { approvals, bots, cloudTurns, messages, projects, tasks } from "@kipivo/db/schema";
import { insertRun } from "../runs";

type Turn = typeof cloudTurns.$inferSelect;
type Bot = typeof bots.$inferSelect;
export const cloudDispatchTarget = { kind: "tool", value: "bot.run.dispatch" } as const;

async function scopedBot(tx: Tx, turn: Turn) {
  const [bot] = await tx
    .select()
    .from(bots)
    .where(
      and(eq(bots.id, turn.botId), eq(bots.workspaceId, turn.workspaceId), isNull(bots.deletedAt)),
    );
  if (!turn.projectId || bot?.defaultProjectId !== turn.projectId || bot.runtimeMode !== "cloud_pi")
    return;
  const [project] = await tx
    .select({ id: projects.id, mode: projects.defaultApprovalMode })
    .from(projects)
    .where(and(eq(projects.id, bot.defaultProjectId), eq(projects.workspaceId, turn.workspaceId)));
  if (project) return { bot, projectId: project.id, mode: project.mode };
}

async function materialize(tx: Tx, turn: Turn, bot: Bot, projectId: string, content: string) {
  const title = content.replace(/\s+/g, " ").slice(0, 180).trimEnd();
  const [message] = await tx
    .select({ fileIds: messages.fileIds, executor: messages.executor, model: messages.model })
    .from(messages)
    .where(eq(messages.id, turn.id));
  const [project] = await tx
    .select({ defaultModel: projects.defaultModel })
    .from(projects)
    .where(eq(projects.id, projectId));
  const [task] = await tx
    .insert(tasks)
    .values({ projectId, title, prompt: content, fileIds: message?.fileIds })
    .returning();
  if (!task) throw new Error("Could not create the cloud Bot task");
  const run = await insertRun(tx, {
    taskId: task.id,
    botId: bot.id,
    messageId: turn.id,
    dispatchSource: turn.source,
    routineId: turn.routineId,
    sandboxComputerId: bot.sandboxComputerId,
    preferredRunnerId: bot.sandboxComputerId ? null : bot.preferredRunnerId,
    executor: message?.executor ?? bot.defaultExecutor,
    model: message?.model ?? project?.defaultModel ?? bot.defaultModel,
  });
  if (turn.isolated) {
    await tx.update(messages).set({ runId: run.id }).where(eq(messages.id, turn.id));
  } else {
    await addBotMessage(tx, {
      botId: bot.id,
      projectId,
      runId: run.id,
      role: "system",
      kind: "run_card",
      content: title,
    });
  }
  await tx.update(cloudTurns).set({ runId: run.id }).where(eq(cloudTurns.id, turn.id));
  return run;
}

export async function requestCloudDispatch(
  tx: Tx,
  turnId: string,
  claimId: string,
  workspaceId: string,
  raw: string,
) {
  const parsed = prompt.safeParse(raw.replaceAll("\0", ""));
  if (!parsed.success) return { result: { status: "rejected" } as BotDispatchResult };
  await lockApprovalPolicy(tx, workspaceId);
  const [turn] = await tx
    .select()
    .from(cloudTurns)
    .where(
      and(
        eq(cloudTurns.id, turnId),
        eq(cloudTurns.workspaceId, workspaceId),
        eq(cloudTurns.status, "running"),
        eq(cloudTurns.claimId, claimId),
      ),
    )
    .for("update");
  if (!turn?.projectId) return { result: { status: "rejected" } as BotDispatchResult };
  if (turn.runId) return { result: { status: "queued", runId: turn.runId } as BotDispatchResult };
  if (turn.approvalId)
    return {
      result: { status: "approval_required", approvalId: turn.approvalId } as BotDispatchResult,
    };
  const context = await scopedBot(tx, turn);
  const rule = await matchApprovalRule(tx, workspaceId, cloudDispatchTarget);
  if (!context || rule === "block") return { result: { status: "rejected" } as BotDispatchResult };
  const { bot, projectId, mode } = context;
  if (rule === "allow" || (mode ?? bot.approvalMode) === "never") {
    const run = await materialize(tx, turn, bot, projectId, parsed.data);
    return { result: { status: "queued", runId: run.id } as BotDispatchResult, run, projectId };
  }
  const [approval] = await tx
    .insert(approvals)
    .values({
      workspaceId,
      botId: bot.id,
      kind: "external_action",
      status: "pending",
      expiresAt: turn.source === "user" ? null : new Date(Date.now() + 30 * 60_000),
      payload: sql`${JSON.stringify({ target: cloudDispatchTarget, description: parsed.data })}::text::jsonb`,
    })
    .returning();
  if (!approval) throw new Error("Could not create a cloud dispatch approval");
  await addBotMessage(tx, {
    botId: bot.id,
    projectId,
    approvalId: approval.id,
    role: "system",
    kind: "approval_card",
    content: "",
  });
  await queueChannelApproval(tx, approval);
  await tx
    .update(cloudTurns)
    .set({ approvalId: approval.id, dispatchPrompt: parsed.data })
    .where(eq(cloudTurns.id, turn.id));
  return {
    result: { status: "approval_required", approvalId: approval.id } as BotDispatchResult,
    approval,
  };
}

export async function applyApprovedCloudDispatch(tx: Tx, approvalId: string, workspaceId: string) {
  const [turn] = await tx
    .select()
    .from(cloudTurns)
    .where(and(eq(cloudTurns.approvalId, approvalId), eq(cloudTurns.workspaceId, workspaceId)))
    .for("update");
  if (!turn || turn.runId) return;
  const context = await scopedBot(tx, turn);
  if (!context || !turn.dispatchPrompt) throw new ORPCError("CONFLICT");
  return {
    projectId: context.projectId,
    run: await materialize(tx, turn, context.bot, context.projectId, turn.dispatchPrompt),
  };
}
