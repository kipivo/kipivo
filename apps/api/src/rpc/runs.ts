import { isTerminal } from "@kipivo/protocol";
import type { BotServices } from "../bots/bots";
import type { NotifyRoutineReport } from "../routines/routine-report";
import { createRunService } from "../run-service";
import { actOnRun, runDto } from "../runs";
import { requestCheckpointRestore } from "../runners/checkpoint-restores";
import { submitRunInput } from "../runners/run-inputs";
import type { ProtectedApi } from "./implementers";

export function runRoutes(
  protectedApi: ProtectedApi,
  { db, realtime, gateway, refineSuggestions }: BotServices,
  notifyRoutineReport: NotifyRoutineReport,
) {
  const service = createRunService({ db, realtime, gateway });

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
      list: protectedApi.tasks.list.handler(({ context, input }) =>
        service.listTasks(context.userId, input),
      ),
      create: protectedApi.tasks.create.handler(({ context, input }) =>
        service.createTask(context.userId, input),
      ),
    },
    runs: {
      pendingReviews: protectedApi.runs.pendingReviews.handler(({ context }) =>
        service.pendingReviews(context.userId),
      ),
      list: protectedApi.runs.list.handler(({ context, input }) =>
        service.listRuns(context.userId, input),
      ),
      get: protectedApi.runs.get.handler(({ context, input }) =>
        service.getRun(context.userId, input),
      ),
      listWorkspace: protectedApi.runs.listWorkspace.handler(({ context, input }) =>
        service.listWorkspaceRuns(context.userId, input),
      ),
      dispatch: protectedApi.runs.dispatch.handler(({ context, input }) =>
        service.dispatchRun(context.userId, input),
      ),
      create: protectedApi.runs.create.handler(({ context, input }) =>
        service.createTaskRun(context.userId, input),
      ),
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
      listReviewComments: protectedApi.runs.listReviewComments.handler(({ context, input }) =>
        service.listReviewComments(context.userId, input),
      ),
      retry: protectedApi.runs.retry.handler(({ context, input }) =>
        runAction(context.userId, input.runId, { type: "retry" }),
      ),
      listArtifacts: protectedApi.runs.listArtifacts.handler(({ context, input }) =>
        service.listArtifacts(context.userId, input),
      ),
    },
    listEvents: protectedApi.listEvents.handler(({ context, input }) =>
      service.listEvents(context.userId, input),
    ),
  };
}
