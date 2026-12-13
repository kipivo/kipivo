import type { CommandResult } from "../types.js";
import type { Body, CommandContext } from "./context.js";
import { type CoreToRunnerMessage } from "@kipivo/protocol/runner";

export function runCheck(scope: CommandContext, body: Body<"check.run">): CommandResult {
  const { ctx, envelope, nowIso, txOut, saveReceipt } = scope;
  const run = ctx.storage.runs.get(body.runId);
  if (
    !run ||
    run.workspaceId !== envelope.workspaceId ||
    !run.baseSha ||
    run.status !== "succeeded" ||
    envelope.clientKind !== "local"
  ) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: "Select a completed local Git run",
    };
  }
  const checkId = ctx.ids.next("check");
  const lastCheck = { checkId, digest: body.digest, status: "running" as const };
  const updated = ctx.storage.runs.updateState({
    id: run.id,
    expectedVersion: run.version,
    patch: {
      status: run.status,
      updatedAt: nowIso,
      lastCheck,
    },
  });
  if (!updated)
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "STALE_VERSION",
      message: "Run changed",
    };
  txOut.emittedEvent = ctx.storage.events.append({
    eventId: ctx.ids.next("ev"),
    workspaceId: run.workspaceId,
    entityType: "run",
    entityId: run.id,
    kind: "check.started",
    at: nowIso,
    version: updated.version,
    payload: lastCheck,
  });
  const request: CoreToRunnerMessage = {
    type: "check.run",
    executionId: run.executionId,
    checkId,
    digest: body.digest,
    baseSha: run.baseSha,
  };
  ctx.storage.outbox.enqueue({
    dedupeKey: checkId,
    kind: "runner.send",
    payload: request,
    nowIso,
  });
  return saveReceipt({
    ok: true,
    commandId: envelope.commandId,
    replayed: false,
    workspaceSeq: txOut.emittedEvent.workspaceSeq,
    data: { checkId },
  });
}
