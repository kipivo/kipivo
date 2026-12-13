import type { CommandResult } from "../types.js";
import type { Body, CommandContext } from "./context.js";
import { type Run, type Task, type Checkpoint } from "@kipivo/protocol/domain";
import { type CoreToRunnerMessage } from "@kipivo/protocol/runner";
import { writableTarget } from "../bot-access.js";

export function startRun(scope: CommandContext, body: Body<"run.start">): CommandResult {
  const { ctx, envelope } = scope;
  const task = ctx.storage.tasks.get(body.taskId);
  if (!task || task.workspaceId !== envelope.workspaceId) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: `Task ${body.taskId} not found in workspace`,
    };
  }
  return dispatchRun(scope, { body, task });
}

export function forkRun(scope: CommandContext, body: Body<"run.fork">): CommandResult {
  const { ctx, envelope } = scope;
  const parentRun = ctx.storage.runs.get(body.parentRunId);
  const checkpoint = ctx.storage.checkpoints.get(body.checkpointId);
  if (
    !parentRun ||
    parentRun.workspaceId !== envelope.workspaceId ||
    !checkpoint ||
    checkpoint.runId !== parentRun.id
  ) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: "Parent run or checkpoint not found in workspace",
    };
  }
  return dispatchRun(scope, { body, parentRun, checkpoint });
}

type DispatchInput =
  | { body: Body<"run.start">; task: Task }
  | { body: Body<"run.fork">; parentRun: Run; checkpoint: Checkpoint };

function dispatchRun(scope: CommandContext, input: DispatchInput): CommandResult {
  const { ctx, bot, envelope, nowIso, txOut, saveReceipt } = scope;
  const source = "task" in input ? input.task : input.parentRun;
  const project = ctx.storage.projects.get(source.projectId);
  if (
    !project ||
    project.workspaceId !== envelope.workspaceId ||
    !writableTarget(ctx, bot, project.id)
  ) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: `Project ${source.projectId} not found`,
    };
  }
  const fork =
    "parentRun" in input
      ? {
          parentRunId: input.parentRun.id,
          forkFromCheckpointId: input.checkpoint.id,
          baseSha: input.checkpoint.commitSha,
        }
      : null;
  const environment = bot ? { environment: bot.environment } : {};
  const runId = ctx.ids.next("run");
  const executionId = ctx.ids.next("exec");
  const executorMode =
    input.body.executorMode ?? ("parentRun" in input ? input.parentRun.executorMode : "api");
  const modelProfile = input.body.modelProfile ?? source.modelProfile;
  const run: Run = {
    id: runId,
    workspaceId: envelope.workspaceId,
    taskId: "task" in input ? input.task.id : input.parentRun.taskId,
    projectId: project.id,
    executionId,
    ...environment,
    status: "dispatching",
    mode: "task" in input ? (input.body.mode ?? "agent") : "agent",
    harnessState: "idle",
    executorMode,
    ...(modelProfile ? { modelProfile } : {}),
    modelSelectionMode:
      input.body.modelSelectionMode ??
      source.modelSelectionMode ??
      (modelProfile ? "pinned" : "auto"),
    ...(fork ?? { parentRunId: null, forkFromCheckpointId: null }),
    createdAt: nowIso,
    updatedAt: nowIso,
    version: 1,
  };
  ctx.storage.runs.insert(run);
  txOut.emittedEvent = ctx.storage.events.append({
    eventId: ctx.ids.next("ev"),
    workspaceId: envelope.workspaceId,
    at: nowIso,
    entityType: "run",
    entityId: runId,
    kind: fork ? "run.forked" : "run.dispatched",
    version: run.version,
    payload: fork
      ? { run, parentRunId: fork.parentRunId, checkpointId: fork.forkFromCheckpointId }
      : { run },
  });
  const runnerMsg: CoreToRunnerMessage = {
    type: "execution.start",
    ...environment,
    executionId,
    workspaceId: envelope.workspaceId,
    runId,
    projectKind: project.kind,
    rootPath: project.rootPath,
    ...(fork ? { baseSha: fork.baseSha } : {}),
    executorMode,
  };
  ctx.storage.outbox.enqueue({
    dedupeKey: `exec.start:${executionId}`,
    kind: "runner.send",
    payload: runnerMsg,
    nowIso,
  });
  return saveReceipt({
    ok: true,
    commandId: envelope.commandId,
    replayed: false,
    workspaceSeq: txOut.emittedEvent.workspaceSeq,
    data: { runId, executionId, ...fork },
  });
}
