import { artifacts, events, projects, runs, runReviewComments, tasks } from "@kipivo/db/schema";
import { parseChecks, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, asc, desc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import {
  ownedProject,
  ownedRun,
  ownedTask,
  requireWorkspaceAccess,
  workspaceIdsWithAccess,
} from "./access";
import type { BotServices } from "./bots/bots";
import { requireRunFlow } from "./runners/run-inputs";
import { createRun, insertRun, runDto } from "./runs";
import { validateAttachments } from "./storage/attachments";

export function createRunService({
  db,
  realtime,
  gateway,
}: Pick<BotServices, "db" | "realtime" | "gateway">) {
  async function notifyQueuedRun(
    workspaceId: string,
    projectId: string,
    run: Parameters<typeof runDto>[0],
  ) {
    await realtime.changed(workspaceId, run.id);
    await gateway.wakeRun(projectId, run);
  }

  return {
    async listTasks(userId: string, input: RpcInput["tasks"]["list"]) {
      await ownedProject(db, userId, input.projectId);
      return db
        .select()
        .from(tasks)
        .where(eq(tasks.projectId, input.projectId))
        .orderBy(asc(tasks.id));
    },
    async createTask(userId: string, input: RpcInput["tasks"]["create"]) {
      const project = await ownedProject(db, userId, input.projectId);
      const task = await db.transaction(async (tx) => {
        await validateAttachments(tx, project.workspaceId, input.fileIds);
        const [row] = await tx.insert(tasks).values(input).returning();
        return row;
      });
      if (!task) throw new Error("Task creation did not return a row");
      await realtime.changed(project.workspaceId);
      return task;
    },
    async pendingReviews(userId: string) {
      const rows = await db
        .select({
          workspaceId: projects.workspaceId,
          projectId: projects.id,
          taskId: tasks.id,
          runId: runs.id,
          title: tasks.title,
          content: artifacts.content,
          truncated: artifacts.truncated,
        })
        .from(runs)
        .innerJoin(tasks, eq(tasks.id, runs.taskId))
        .innerJoin(projects, eq(projects.id, tasks.projectId))
        .leftJoin(artifacts, and(eq(artifacts.runId, runs.id), eq(artifacts.kind, "checks")))
        .where(
          and(
            eq(runs.status, "awaiting_review"),
            inArray(projects.workspaceId, workspaceIdsWithAccess(db, userId, "maintainer")),
          ),
        )
        .orderBy(desc(runs.createdAt), desc(runs.id))
        .limit(5);
      return rows.map(({ content, truncated, ...row }) => {
        const checks = content && !truncated ? parseChecks(content) : null;
        return {
          ...row,
          checks: !checks?.length
            ? ("unavailable" as const)
            : checks.every((check) => check.status === "passed")
              ? ("passed" as const)
              : ("failed" as const),
        };
      });
    },
    async listRuns(userId: string, input: RpcInput["runs"]["list"]) {
      await ownedTask(db, userId, input.taskId);
      const rows = await db
        .select()
        .from(runs)
        .where(eq(runs.taskId, input.taskId))
        .orderBy(desc(runs.createdAt), desc(runs.id));
      return rows.map(runDto);
    },
    async getRun(userId: string, input: RpcInput["runs"]["get"]) {
      const { run, task, project } = await ownedRun(db, userId, input.runId);
      return {
        ...runDto(run),
        projectId: task.projectId,
        workspaceId: project.workspaceId,
        fileIds: task.fileIds,
      };
    },
    async listWorkspaceRuns(
      userId: string,
      input: RpcInput["runs"]["listWorkspace"] & { limit: number },
    ) {
      await requireWorkspaceAccess(db, userId, input.workspaceId);
      const rows = await db
        .select({ run: runs, projectId: tasks.projectId, title: tasks.title })
        .from(runs)
        .innerJoin(tasks, eq(tasks.id, runs.taskId))
        .innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(
          and(
            eq(projects.workspaceId, input.workspaceId),
            input.projectId ? eq(projects.id, input.projectId) : undefined,
            input.botId ? eq(runs.botId, input.botId) : undefined,
            input.status ? eq(runs.status, input.status) : undefined,
          ),
        )
        .orderBy(desc(runs.createdAt), desc(runs.id))
        .limit(input.limit);
      return rows.map(({ run, projectId, title }) => ({
        ...runDto(run),
        projectId,
        ...(input.botId && { title }),
      }));
    },
    async dispatchRun(userId: string, input: RpcInput["runs"]["dispatch"]) {
      const { workspaceId, projectId, title, prompt, requiredLabels, ...options } = input;
      const run = await db.transaction(async (tx) => {
        const project = await ownedProject(tx, userId, projectId);
        if (project.workspaceId !== workspaceId) throw new ORPCError("NOT_FOUND");
        await requireWorkspaceAccess(tx, userId, workspaceId, "member", true);
        await requireRunFlow(tx, { projectId, ...options });
        const [task] = await tx
          .insert(tasks)
          .values({ projectId, title, prompt, requiredLabels })
          .returning({ id: tasks.id });
        if (!task) throw new Error("Task creation did not return a row");
        return insertRun(tx, {
          ...options,
          taskId: task.id,
          model: options.model ?? project.defaultModel,
        });
      });
      await notifyQueuedRun(workspaceId, projectId, run);
      return { ...runDto(run), projectId };
    },
    async createTaskRun(userId: string, input: RpcInput["runs"]["create"]) {
      const { run, workspaceId, projectId } = await createRun(db, userId, input);
      await notifyQueuedRun(workspaceId, projectId, run);
      return runDto(run);
    },
    async listReviewComments(userId: string, input: RpcInput["runs"]["listReviewComments"]) {
      await ownedRun(db, userId, input.runId);
      const rows = await db
        .select()
        .from(runReviewComments)
        .where(eq(runReviewComments.runId, input.runId))
        .orderBy(asc(runReviewComments.id));
      return rows.map(({ createdAt, ...comment }) => ({
        ...comment,
        createdAt: createdAt.toISOString(),
      }));
    },
    async listArtifacts(userId: string, input: RpcInput["runs"]["listArtifacts"]) {
      await ownedRun(db, userId, input.runId);
      return db
        .select()
        .from(artifacts)
        .where(eq(artifacts.runId, input.runId))
        .orderBy(asc(artifacts.kind));
    },
    async listEvents(userId: string, input: RpcInput["listEvents"]) {
      const { run } = await ownedRun(db, userId, input.runId);
      return db
        .select({
          seq: events.seq,
          kind: events.kind,
          payload: sql<string>`${events.payload}::text`.mapWith(
            (text: string): RpcOutput["listEvents"][number]["payload"] => JSON.parse(text),
          ),
        })
        .from(events)
        .where(
          and(
            eq(events.runId, input.runId),
            gt(events.seq, input.afterSeq),
            lte(events.seq, run.ackedSeq),
          ),
        )
        .orderBy(asc(events.seq))
        .limit(500);
    },
  };
}
