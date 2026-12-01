import { ORPCError } from "@orpc/server";
import { isTerminal, parseChecks, type runEvent } from "@kipivo/protocol";
import { and, asc, desc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  ownedProject,
  ownedRun,
  ownedTask,
  requireWorkspaceAccess,
  workspaceIdsWithAccess,
} from "../access";
import type { BotServices } from "../bots/bots";
import { artifacts, events, projects, runs, runReviewComments, tasks } from "../db/schema";
import type { NotifyRoutineReport } from "../routines/routine-report";
import { actOnRun, createRun, insertRun, runDto } from "../runs";
import { requestCheckpointRestore } from "../runners/checkpoint-restores";
import { requireRunFlow, submitRunInput } from "../runners/run-inputs";
import { validateAttachments } from "../storage/attachments";
import type { ProtectedApi } from "./implementers";

export function runRoutes(
  protectedApi: ProtectedApi,
  { db, realtime, gateway, refineSuggestions }: BotServices,
  notifyRoutineReport: NotifyRoutineReport,
) {
  async function runAction(userId: string, runId: string, action: Parameters<typeof actOnRun>[3]) {
    const { workspaceId, projectId, run, parent, routineReport } = await actOnRun(
      db,
      userId,
      runId,
      action,
    );
    if (routineReport) notifyRoutineReport(routineReport);
    gateway.flushChannels();
    if (parent) {
      if (parent.status === "rejected") refineSuggestions?.(parent.id);
      await realtime.changed(workspaceId, parent.id);
    }
    await realtime.changed(workspaceId, run.id);
    const actedOn = parent ?? run;
    if (actedOn.status !== "queued") gateway.progress(actedOn.id);
    if (actedOn.runnerId && isTerminal(actedOn.status))
      await gateway.cleanup(actedOn.runnerId, actedOn.id);
    if (run.status === "queued") await gateway.wakeRun(projectId, run);
    else if (run.sandboxComputerId && run.status === "merging")
      await gateway.wakeRun(projectId, run);
    else if (run.runnerId) await gateway.wake(run.runnerId);
    return runDto(run);
  }

  return {
    tasks: {
      list: protectedApi.tasks.list.handler(async ({ context, input }) => {
        await ownedProject(db, context.userId, input.projectId);
        return db
          .select()
          .from(tasks)
          .where(eq(tasks.projectId, input.projectId))
          .orderBy(asc(tasks.id));
      }),
      create: protectedApi.tasks.create.handler(async ({ context, input }) => {
        const project = await ownedProject(db, context.userId, input.projectId);
        const task = await db.transaction(async (tx) => {
          await validateAttachments(tx, project.workspaceId, input.fileIds);
          const [row] = await tx.insert(tasks).values(input).returning();
          return row;
        });
        if (!task) throw new Error("Task creation did not return a row");
        await realtime.changed(project.workspaceId);
        return task;
      }),
    },
    runs: {
      pendingReviews: protectedApi.runs.pendingReviews.handler(async ({ context }) => {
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
              inArray(
                projects.workspaceId,
                workspaceIdsWithAccess(db, context.userId, "maintainer"),
              ),
            ),
          )
          .orderBy(desc(runs.createdAt), desc(runs.id))
          .limit(5);
        return rows.map(({ content, truncated, ...row }) => {
          const checks = content && !truncated ? parseChecks(content) : null;
          return {
            ...row,
            checks: !checks?.length
              ? "unavailable"
              : checks.every((check) => check.status === "passed")
                ? "passed"
                : "failed",
          };
        });
      }),
      list: protectedApi.runs.list.handler(async ({ context, input }) => {
        await ownedTask(db, context.userId, input.taskId);
        const rows = await db
          .select()
          .from(runs)
          .where(eq(runs.taskId, input.taskId))
          .orderBy(desc(runs.createdAt), desc(runs.id));
        return rows.map(runDto);
      }),
      get: protectedApi.runs.get.handler(async ({ context, input }) => {
        const { run, task, project } = await ownedRun(db, context.userId, input.runId);
        return {
          ...runDto(run),
          projectId: task.projectId,
          workspaceId: project.workspaceId,
          fileIds: task.fileIds,
        };
      }),
      listWorkspace: protectedApi.runs.listWorkspace.handler(async ({ context, input }) => {
        await requireWorkspaceAccess(db, context.userId, input.workspaceId);
        const rows = await db
          .select({ run: runs, projectId: tasks.projectId })
          .from(runs)
          .innerJoin(tasks, eq(tasks.id, runs.taskId))
          .innerJoin(projects, eq(projects.id, tasks.projectId))
          .where(
            and(
              eq(projects.workspaceId, input.workspaceId),
              input.projectId ? eq(projects.id, input.projectId) : undefined,
              input.status ? eq(runs.status, input.status) : undefined,
            ),
          )
          .orderBy(desc(runs.createdAt), desc(runs.id))
          .limit(input.limit);
        return rows.map(({ run, projectId }) => ({ ...runDto(run), projectId }));
      }),
      dispatch: protectedApi.runs.dispatch.handler(async ({ context, input }) => {
        const { workspaceId, projectId, title, prompt, requiredLabels, ...options } = input;
        const run = await db.transaction(async (tx) => {
          const project = await ownedProject(tx, context.userId, projectId);
          if (project.workspaceId !== workspaceId) throw new ORPCError("NOT_FOUND");
          await requireWorkspaceAccess(tx, context.userId, workspaceId, "member", true);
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
        await realtime.changed(workspaceId, run.id);
        await gateway.wakeRun(projectId, run);
        return { ...runDto(run), projectId };
      }),
      create: protectedApi.runs.create.handler(async ({ context, input }) => {
        const { run, workspaceId, projectId } = await createRun(db, context.userId, input);
        await realtime.changed(workspaceId, run.id);
        await gateway.wakeRun(projectId, run);
        return runDto(run);
      }),
      steer: protectedApi.runs.steer.handler(async ({ context, input }) => {
        const { inputId, runnerId } = await submitRunInput(db, context.userId, "steer", input);
        await gateway.wake(runnerId);
        return { inputId };
      }),
      queueFollowUp: protectedApi.runs.queueFollowUp.handler(async ({ context, input }) => {
        const { inputId, runnerId } = await submitRunInput(db, context.userId, "queue", input);
        await gateway.wake(runnerId);
        return { inputId };
      }),
      cancel: protectedApi.runs.cancel.handler(({ context, input }) =>
        runAction(context.userId, input.runId, { type: "cancel" }),
      ),
      approve: protectedApi.runs.approve.handler(({ context, input }) =>
        runAction(context.userId, input.runId, { type: "approve", ...input }),
      ),
      followUp: protectedApi.runs.followUp.handler(({ context, input }) =>
        runAction(context.userId, input.runId, { type: "followUp", feedback: input.feedback }),
      ),
      restoreCheckpoint: protectedApi.runs.restoreCheckpoint.handler(async ({ context, input }) => {
        const { run, workspaceId } = await requestCheckpointRestore(
          db,
          context.userId,
          input.runId,
        );
        await realtime.changed(workspaceId, run.id);
        if (run.runnerId && run.checkpointRestoreStatus === "pending")
          await gateway.wake(run.runnerId);
        return runDto(run);
      }),
      reject: protectedApi.runs.reject.handler(({ context, input }) =>
        runAction(context.userId, input.runId, {
          type: "reject",
          feedback: input.feedback,
          inlineComments: input.inlineComments,
        }),
      ),
      resolveConflict: protectedApi.runs.resolveConflict.handler(({ context, input }) =>
        runAction(context.userId, input.runId, { type: "resolveConflict" }),
      ),
      listReviewComments: protectedApi.runs.listReviewComments.handler(
        async ({ context, input }) => {
          await ownedRun(db, context.userId, input.runId);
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
      ),
      retry: protectedApi.runs.retry.handler(({ context, input }) =>
        runAction(context.userId, input.runId, { type: "retry" }),
      ),
      listArtifacts: protectedApi.runs.listArtifacts.handler(async ({ context, input }) => {
        await ownedRun(db, context.userId, input.runId);
        return db
          .select()
          .from(artifacts)
          .where(eq(artifacts.runId, input.runId))
          .orderBy(asc(artifacts.kind));
      }),
    },
    listEvents: protectedApi.listEvents.handler(async ({ context, input }) => {
      const { run } = await ownedRun(db, context.userId, input.runId);
      return db
        .select({
          seq: events.seq,
          kind: events.kind,
          payload: sql<string>`${events.payload}::text`.mapWith(
            (text: string): z.infer<typeof runEvent>["payload"] => JSON.parse(text),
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
    }),
  };
}
