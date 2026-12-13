import type { CommandResult } from "../types.js";
import type { Body, CommandContext } from "./context.js";
import { type CoreToRunnerMessage } from "@kipivo/protocol/runner";

export function restoreCheckpoint(
  scope: CommandContext,
  body: Body<"checkpoint.restore">,
): CommandResult {
  const { ctx, envelope, nowIso, txOut, saveReceipt } = scope;
  const run = ctx.storage.runs.get(body.runId);
  const checkpoint = ctx.storage.checkpoints.get(body.checkpointId);
  if (
    envelope.clientKind !== "local" ||
    !run ||
    !checkpoint ||
    checkpoint.workspaceId !== run.workspaceId ||
    checkpoint.runId !== run.id ||
    !run.worktreePath ||
    run.lastCheck?.status === "running" ||
    !["succeeded", "failed", "interrupted"].includes(run.status)
  ) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: "Checkpoint or run not found",
    };
  }
  txOut.emittedEvent = ctx.storage.events.append({
    eventId: "restore.intent." + envelope.commandId,
    workspaceId: envelope.workspaceId,
    at: nowIso,
    entityType: "checkpoint",
    entityId: checkpoint.id,
    kind: "checkpoint.restore.requested",
    version: 1,
    payload: { runId: run.id, checkpointId: checkpoint.id, restoreId: envelope.commandId },
  });
  const restoreMsg: CoreToRunnerMessage = {
    type: "checkpoint.restore",
    restoreId: envelope.commandId,
    executionId: run.executionId,
    checkpointId: checkpoint.id,
    commitSha: checkpoint.commitSha,
  };
  ctx.storage.outbox.enqueue({
    dedupeKey: `checkpoint.restore:${checkpoint.id}:${envelope.commandId}`,
    kind: "runner.send",
    payload: restoreMsg,
    nowIso,
  });
  return saveReceipt({
    ok: true,
    commandId: envelope.commandId,
    replayed: false,
    workspaceSeq: txOut.emittedEvent.workspaceSeq,
    data: { checkpointId: checkpoint.id },
  });
}
