import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import type { Tx } from "@kipivo/db/factory";
import { bots, cloudTurns, messages, projects, runs, tasks } from "@kipivo/db/schema";

export async function currentSubagentTurn(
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

export async function recordSubagentResult(tx: Tx, run: typeof runs.$inferSelect) {
  if (!run.parentMessageId || !run.botId) return;
  const [scope] = await tx
    .select({ workspaceId: projects.workspaceId, projectId: projects.id, title: tasks.title })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(bots, and(eq(bots.id, run.botId), eq(bots.workspaceId, projects.workspaceId)))
    .where(eq(tasks.id, run.taskId))
    // Message sends lock the same Bot before starting a new turn.
    .for("no key update", { of: bots });
  if (
    !scope ||
    !(await currentSubagentTurn(
      tx,
      { id: run.parentMessageId, botId: run.botId },
      scope.workspaceId,
    ))
  )
    return;
  await tx.insert(messages).values({
    botId: run.botId,
    runId: run.id,
    projectId: scope.projectId,
    kind: "subagent_result",
    role: "system",
    content: JSON.stringify({
      label: run.subagentLabel,
      title: scope.title,
      status: run.status,
      summary: run.summary?.slice(0, 4000) ?? null,
      executor: run.executor,
      model: run.model,
    }),
  });
}
