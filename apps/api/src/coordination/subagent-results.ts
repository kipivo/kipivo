import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Tx } from "@kipivo/db/factory";
import { bots, cloudTurns, messages, projects, runs, tasks } from "@kipivo/db/schema";

export async function recordSubagentResult(tx: Tx, run: typeof runs.$inferSelect) {
  if (!run.parentMessageId || !run.botId) return;
  const [scope] = await tx
    .select({ workspaceId: projects.workspaceId, projectId: projects.id, title: tasks.title })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(bots, and(eq(bots.id, run.botId), eq(bots.workspaceId, projects.workspaceId)))
    .where(and(eq(tasks.id, run.taskId), isNull(bots.deletedAt)))
    .for("no key update", { of: bots });
  if (!scope) return;
  const [origin] = await tx
    .select({ id: cloudTurns.id })
    .from(cloudTurns)
    .where(
      and(
        eq(cloudTurns.id, run.parentMessageId),
        eq(cloudTurns.botId, run.botId),
        eq(cloudTurns.workspaceId, scope.workspaceId),
        inArray(cloudTurns.status, ["running", "complete"]),
      ),
    )
    .for("share");
  if (!origin) return;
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
