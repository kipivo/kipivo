import type { CommandResult } from "../types.js";
import type { Body, CommandContext } from "./context.js";
import { canTransitionRun } from "@kipivo/protocol/domain";
import { type CoreToRunnerMessage } from "@kipivo/protocol/runner";
import { redactSecrets } from "../../policy/index.js";

export function cancelRun(scope: CommandContext, body: Body<"run.cancel">): CommandResult {
  const { ctx, envelope, nowIso, txOut, saveReceipt } = scope;
  const run = ctx.storage.runs.get(body.runId);
  if (!run || run.workspaceId !== envelope.workspaceId) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: `Run ${body.runId} not found`,
    };
  }
  if (envelope.expectedVersion !== undefined && run.version !== envelope.expectedVersion) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "STALE_VERSION",
      message: `Expected run version ${envelope.expectedVersion}, actual ${run.version}`,
    };
  }
  if (!canTransitionRun(run.status, "cancelling")) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "ALREADY_DECIDED",
      message: `Run ${run.id} cannot transition from ${run.status} to cancelling`,
    };
  }
  const updated = ctx.storage.runs.updateState({
    id: run.id,
    expectedVersion: run.version,
    patch: {
      status: "cancelling",
      updatedAt: nowIso,
    },
  });
  if (!updated) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "STALE_VERSION",
      message: "Concurrent run update detected",
    };
  }
  txOut.emittedEvent = ctx.storage.events.append({
    eventId: ctx.ids.next("ev"),
    workspaceId: envelope.workspaceId,
    at: nowIso,
    entityType: "run",
    entityId: updated.id,
    kind: "run.cancelling",
    version: updated.version,
    payload: { runId: updated.id, reason: body.reason },
  });
  const cancelMsg: CoreToRunnerMessage = {
    type: "execution.cancel",
    executionId: updated.executionId,
    ...(body.reason ? { reason: body.reason } : {}),
  };
  ctx.storage.outbox.enqueue({
    dedupeKey: `exec.cancel:${updated.executionId}:${updated.version}`,
    kind: "runner.send",
    payload: cancelMsg,
    nowIso,
  });
  txOut.cancelledRunId = updated.id;
  txOut.cancelledReason = body.reason ?? "Run cancelled";
  return saveReceipt({
    ok: true,
    commandId: envelope.commandId,
    replayed: false,
    workspaceSeq: txOut.emittedEvent.workspaceSeq,
    data: { runId: updated.id, status: updated.status },
  });
}

export function steerRun(scope: CommandContext, body: Body<"run.steer">): CommandResult {
  const { ctx, envelope, nowIso, txOut, saveReceipt } = scope;
  const run = ctx.storage.runs.get(body.runId);
  if (!run || run.workspaceId !== envelope.workspaceId) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: `Run ${body.runId} not found`,
    };
  }
  if (envelope.expectedVersion !== undefined && run.version !== envelope.expectedVersion)
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "STALE_VERSION",
      message: "Run changed before steering",
    };
  if (run.harnessState !== "running" || !["running", "awaiting_approval"].includes(run.status))
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "ALREADY_DECIDED",
      message: "Run cannot receive instructions",
    };
  txOut.emittedEvent = ctx.storage.events.append({
    eventId: ctx.ids.next("ev"),
    workspaceId: envelope.workspaceId,
    at: nowIso,
    entityType: "run",
    entityId: run.id,
    kind: "run.steered",
    version: run.version,
    payload: {
      runId: run.id,
      mode: body.mode,
      message: redactSecrets(body.message),
    },
  });
  return saveReceipt({
    ok: true,
    commandId: envelope.commandId,
    replayed: false,
    workspaceSeq: txOut.emittedEvent.workspaceSeq,
    data: { runId: run.id, mode: body.mode },
  });
}
