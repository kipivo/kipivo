import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@kipivo/db/factory";
import { projects, runs, tasks } from "@kipivo/db/schema";

export function listRecentBotRuns(db: Db, scope: { botId: string; workspaceId: string }) {
  return db
    .select({
      runId: runs.id,
      taskId: tasks.id,
      projectId: projects.id,
      title: sql<string>`left(${tasks.title}, 80)`,
      status: runs.status,
    })
    .from(runs)
    .innerJoin(tasks, eq(tasks.id, runs.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(runs.botId, scope.botId), eq(projects.workspaceId, scope.workspaceId)))
    .orderBy(desc(runs.id))
    .limit(6);
}
