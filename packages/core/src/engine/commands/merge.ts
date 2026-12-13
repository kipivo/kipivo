import type { CommandResult } from "../types.js";
import type { Body, CommandContext } from "./context.js";
import { type CoreToRunnerMessage } from "@kipivo/protocol/runner";

export function executeMerge(scope: CommandContext, body: Body<"merge.execute">): CommandResult {
  const { ctx, envelope, nowIso, txOut, saveReceipt } = scope;
  if (envelope.clientKind !== "local") {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: "Merging requires a local client",
    };
  }
  const run = ctx.storage.runs.get(body.runId);
  if (!run || run.workspaceId !== envelope.workspaceId) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: `Run ${body.runId} not found`,
    };
  }
  if (
    run.status !== "succeeded" ||
    run.lastCheck?.digest !== body.digest ||
    !["passed", "unconfigured"].includes(run.lastCheck.status)
  ) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "STALE_VERSION",
      message: "Run checks on the current revision before merging",
    };
  }
  txOut.emittedEvent = ctx.storage.events.append({
    eventId: ctx.ids.next("ev"),
    workspaceId: envelope.workspaceId,
    at: nowIso,
    entityType: "run",
    entityId: run.id,
    kind: "merge.requested",
    version: run.version,
    payload: { runId: run.id, strategy: body.strategy },
  });
  const mergeMsg: CoreToRunnerMessage = {
    type: "merge.execute",
    executionId: run.executionId,
    strategy: body.strategy,
    expectedHeadSha: body.expectedHeadSha,
    digest: body.digest,
  };
  ctx.storage.outbox.enqueue({
    dedupeKey: `merge:${run.executionId}:${envelope.commandId}`,
    kind: "runner.send",
    payload: mergeMsg,
    nowIso,
  });
  return saveReceipt({
    ok: true,
    commandId: envelope.commandId,
    replayed: false,
    workspaceSeq: txOut.emittedEvent.workspaceSeq,
    data: { runId: run.id, strategy: body.strategy },
  });
}
