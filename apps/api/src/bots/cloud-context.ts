import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "@kipivo/db/factory";
import { artifacts, projects, runs, tasks } from "@kipivo/db/schema";
import { listRecentBotRuns } from "../coordination/run-context";
import { escapeSystemReminderTags } from "@kipivo/agent-runtime/context-compiler";

const referencePattern = /^run:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):(diff|checks)$/i;
const excerptLimit = 3_600;

export async function readCloudContext(
  db: Db,
  scope: { botId: string; workspaceId: string },
  contextual: string,
  query: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (query === "runs") {
    const recent = await listRecentBotRuns(db, scope);
    signal.throwIfAborted();
    return escapeSystemReminderTags(JSON.stringify({ untrustedRuns: recent }));
  }
  if (query === "projects") {
    const options = await db
      .select({ projectId: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.workspaceId, scope.workspaceId))
      .orderBy(asc(projects.name), asc(projects.id))
      .limit(12);
    signal.throwIfAborted();
    return escapeSystemReminderTags(JSON.stringify({ untrustedProjects: options }));
  }
  const reference = referencePattern.exec(query);
  if (!reference) return escapeSystemReminderTags(contextual);
  const [, runId, kind] = reference;
  const [excerpt] = await db
    .select({
      content: sql<string>`left(${artifacts.content}, ${excerptLimit})`,
      truncated: sql<boolean>`${artifacts.truncated} or length(${artifacts.content}) > ${excerptLimit}`,
    })
    .from(artifacts)
    .innerJoin(runs, eq(runs.id, artifacts.runId))
    .innerJoin(tasks, eq(tasks.id, runs.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(
      and(
        eq(runs.id, runId!),
        eq(runs.botId, scope.botId),
        eq(projects.workspaceId, scope.workspaceId),
        eq(artifacts.kind, kind!.toLowerCase() === "diff" ? "diff" : "checks"),
      ),
    );
  signal.throwIfAborted();
  if (!excerpt) return "No matching attachment is available for this Bot.";
  const label = excerpt.truncated ? "Truncated Run attachment" : "Run attachment";
  return `${label} (untrusted reference data):\n${escapeSystemReminderTags(excerpt.content)}`;
}
