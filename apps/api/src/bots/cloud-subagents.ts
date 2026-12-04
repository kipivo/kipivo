import { type BotSubagentResult, subagentInput } from "@kipivo/agent-runtime";
import { permitsBackgroundRun } from "../agent/limits";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { Tx } from "@kipivo/db/factory";
import { approvals, bots, cloudTurns, messages, projects, runs, tasks } from "@kipivo/db/schema";
import { queueChannelApproval } from "../channels/outbox";
import { insertRun, transitionRun } from "../runs";
import { lockApprovalPolicy, matchApprovalRule } from "./approval-rules";
import { cloudDispatchTarget } from "./cloud-dispatch";
import { addBotMessage, addRunCard } from "./messages";
import { lockWorkspaceBot } from "./records";

type Turn = typeof cloudTurns.$inferSelect;
type Run = typeof runs.$inferSelect;
type Approval = typeof approvals.$inferSelect;
type Spawn = {
  result: BotSubagentResult;
  approval?: Approval;
  run?: Run;
  projectId?: string;
};
const rejected: Spawn = { result: { status: "rejected" } };
const maxSubagents = 12;

async function currentSubagentTurn(
  tx: Tx,
  source: { id: string; botId: string },
  workspaceId: string,
) {
  const [turn] = await tx
    .select({ id: cloudTurns.id })
    .from(cloudTurns)
    .innerJoin(bots, eq(bots.id, cloudTurns.botId))
    .where(
      and(
        eq(cloudTurns.id, source.id),
        eq(cloudTurns.botId, source.botId),
        eq(cloudTurns.workspaceId, workspaceId),
        eq(bots.workspaceId, workspaceId),
        isNull(bots.deletedAt),
        inArray(cloudTurns.status, ["running", "complete"]),
      ),
    );
  if (!turn) return false;
  const [newer] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(eq(messages.botId, source.botId), eq(messages.role, "user"), gt(messages.id, source.id)),
    )
    .limit(1);
  return !newer;
}

export async function requestSubagent(tx: Tx, source: Turn, raw: unknown): Promise<Spawn> {
  const parsed = subagentInput.safeParse(raw);
  if (!parsed.success || !source.claimId || !source.dispatchAllowed) return rejected;
  await lockApprovalPolicy(tx, source.workspaceId);
  const bot = await lockWorkspaceBot(tx, source.workspaceId, source.botId);
  if (bot?.runtimeMode !== "cloud_pi") return rejected;
  const [turn] = await tx
    .select()
    .from(cloudTurns)
    .where(
      and(
        eq(cloudTurns.id, source.id),
        eq(cloudTurns.claimId, source.claimId),
        eq(cloudTurns.status, "running"),
      ),
    )
    .for("update");
  if (!turn || !(await currentSubagentTurn(tx, turn, source.workspaceId))) return rejected;
  const { title, prompt, label } = parsed.data;
  const projectId = parsed.data.projectId ?? source.projectId;
  if (!projectId) return rejected;
  const [project] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, source.workspaceId)));
  const rule = await matchApprovalRule(tx, source.workspaceId, cloudDispatchTarget);
  if (!project || rule === "block" || !(await permitsBackgroundRun(tx, source.workspaceId)))
    return rejected;
  const [message] = await tx.select().from(messages).where(eq(messages.id, source.id));
  if (!message) return rejected;
  const executor = parsed.data.executor ?? message.executor ?? bot.defaultExecutor;
  const model = parsed.data.model ?? (message.executor ? message.model : bot.defaultModel);
  const previous = await tx
    .select({
      id: runs.id,
      executor: runs.executor,
      model: runs.model,
      label: runs.subagentLabel,
      projectId: tasks.projectId,
      title: tasks.title,
      prompt: tasks.prompt,
      approvalId: approvals.id,
      approvalStatus: approvals.status,
    })
    .from(runs)
    .innerJoin(tasks, eq(tasks.id, runs.taskId))
    .leftJoin(
      approvals,
      and(
        eq(approvals.runId, runs.id),
        eq(approvals.kind, "external_action"),
        isNull(approvals.requestId),
      ),
    )
    .where(eq(runs.parentMessageId, source.id))
    .limit(maxSubagents);
  const duplicate = previous.find(
    (item) =>
      item.projectId === projectId &&
      item.executor === executor &&
      item.model === model &&
      item.label === (label ?? null) &&
      item.title === title &&
      item.prompt === prompt,
  );
  if (duplicate) {
    if (duplicate.approvalId && duplicate.approvalStatus === "pending")
      return {
        result: {
          status: "approval_required",
          runId: duplicate.id,
          approvalId: duplicate.approvalId,
        },
      };
    if (!duplicate.approvalId || duplicate.approvalStatus === "approved")
      return { result: { status: "queued", runId: duplicate.id } };
    return rejected;
  }
  if (previous.length >= maxSubagents) return rejected;
  const [task] = await tx.insert(tasks).values({ projectId, title, prompt }).returning();
  if (!task) throw new Error("Could not create subagent task");
  const run = await insertRun(tx, {
    taskId: task.id,
    botId: bot.id,
    messageId: source.id,
    parentMessageId: source.id,
    subagentLabel: label,
    dispatchSource: source.source,
    sandboxComputerId: bot.sandboxComputerId,
    preferredRunnerId: bot.sandboxComputerId ? null : bot.preferredRunnerId,
    executor,
    model,
  });
  if (rule === "allow" || bot.approvalMode === "never") {
    await addRunCard(tx, bot.id, run.id, projectId, title);
    return { result: { status: "queued", runId: run.id }, run, projectId };
  }
  const [approval] = await tx
    .insert(approvals)
    .values({
      workspaceId: source.workspaceId,
      botId: bot.id,
      runId: run.id,
      kind: "external_action",
      status: "pending",
      expiresAt: source.source === "user" ? null : new Date(Date.now() + 30 * 60_000),
      payload: sql`${JSON.stringify({ target: cloudDispatchTarget, description: title })}::text::jsonb`,
    })
    .returning();
  if (!approval) throw new Error("Could not create subagent approval");
  await addBotMessage(tx, {
    botId: bot.id,
    projectId,
    runId: run.id,
    approvalId: approval.id,
    kind: "approval_card",
    role: "system",
    content: "",
  });
  await queueChannelApproval(tx, approval);
  return {
    result: { status: "approval_required", runId: run.id, approvalId: approval.id },
    approval,
  };
}

export async function settleSubagentDispatch(
  tx: Tx,
  approval: Approval,
  run: Run | undefined,
  allow: boolean,
) {
  if (
    approval.kind !== "external_action" ||
    approval.requestId ||
    !approval.botId ||
    !run?.parentMessageId ||
    run.botId !== approval.botId
  )
    return;
  if (run.status !== "queued") return { approved: false } as const;
  const approved =
    allow &&
    (await currentSubagentTurn(
      tx,
      { id: run.parentMessageId, botId: approval.botId },
      approval.workspaceId,
    )) &&
    (await permitsBackgroundRun(tx, approval.workspaceId));
  if (!approved) {
    await transitionRun(tx, run.id, "queued", "cancelled");
    return { approved: false } as const;
  }
  const [task] = await tx
    .select({ title: tasks.title, projectId: tasks.projectId })
    .from(tasks)
    .where(eq(tasks.id, run.taskId));
  if (task) await addRunCard(tx, approval.botId, run.id, task.projectId, task.title);
  return { approved: true, run } as const;
}
