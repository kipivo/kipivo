import type { CommandResult } from "../types.js";
import type { Body, CommandContext } from "./context.js";
import { type ReviewComment } from "@kipivo/protocol/domain";
import { redactSecrets } from "../../policy/index.js";

export function addComment(scope: CommandContext, body: Body<"review.comment.add">): CommandResult {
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
  const lineStart = Math.min(body.lineStart, body.lineEnd);
  const lineEnd = Math.max(body.lineStart, body.lineEnd);
  const safeBody = redactSecrets(body.body);
  const comment: ReviewComment = {
    id: ctx.ids.next("rev"),
    workspaceId: envelope.workspaceId,
    runId: run.id,
    file: body.file,
    lineStart,
    lineEnd,
    hunkHash: body.hunkHash,
    body: safeBody,
    status: "open",
    authorDeviceId: envelope.deviceId,
    createdAt: nowIso,
    version: 1,
  };
  ctx.storage.reviews.insert(comment);
  txOut.emittedEvent = ctx.storage.events.append({
    eventId: ctx.ids.next("ev"),
    workspaceId: envelope.workspaceId,
    at: nowIso,
    entityType: "review_comment",
    entityId: comment.id,
    kind: "review.comment.added",
    version: comment.version,
    payload: { comment },
  });

  let steered = false;
  let lastSeq = txOut.emittedEvent.workspaceSeq;
  if (body.steerRun) {
    const steerMode = body.steerMode ?? "queue";
    const lineLabel = lineStart === lineEnd ? `L${lineStart}` : `L${lineStart}-L${lineEnd}`;
    const steerMessage = `[Review ${comment.file}:${lineLabel} #${comment.hunkHash}] ${safeBody}`;
    const steerEvent = ctx.storage.events.append({
      eventId: ctx.ids.next("ev"),
      workspaceId: envelope.workspaceId,
      at: nowIso,
      entityType: "run",
      entityId: run.id,
      kind: "run.steered",
      version: run.version,
      payload: {
        runId: run.id,
        mode: steerMode,
        message: steerMessage,
        reviewCommentId: comment.id,
      },
    });
    txOut.extraEmittedEvents.push(steerEvent);
    lastSeq = steerEvent.workspaceSeq;
    steered = true;
  }

  return saveReceipt({
    ok: true,
    commandId: envelope.commandId,
    replayed: false,
    workspaceSeq: lastSeq,
    data: { commentId: comment.id, runId: run.id, steered },
  });
}

export function resolveComment(
  scope: CommandContext,
  body: Body<"review.comment.resolve">,
): CommandResult {
  const { ctx, envelope, nowIso, txOut, saveReceipt } = scope;
  const existing = ctx.storage.reviews.get(body.commentId);
  if (!existing || existing.workspaceId !== envelope.workspaceId) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: `Review comment ${body.commentId} not found`,
    };
  }
  if (existing.status === "resolved") {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "ALREADY_DECIDED",
      message: `Review comment ${existing.id} is already resolved`,
    };
  }
  if (envelope.expectedVersion !== undefined && existing.version !== envelope.expectedVersion) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "STALE_VERSION",
      message: `Expected review comment version ${envelope.expectedVersion}, actual ${existing.version}`,
    };
  }
  const resolved = ctx.storage.reviews.resolve({
    id: existing.id,
    expectedVersion: existing.version,
    resolvedAt: nowIso,
  });
  if (!resolved) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "ALREADY_DECIDED",
      message: "Concurrent review comment resolution detected",
    };
  }
  txOut.emittedEvent = ctx.storage.events.append({
    eventId: ctx.ids.next("ev"),
    workspaceId: envelope.workspaceId,
    at: nowIso,
    entityType: "review_comment",
    entityId: resolved.id,
    kind: "review.comment.resolved",
    version: resolved.version,
    payload: { commentId: resolved.id, runId: resolved.runId, status: resolved.status },
  });
  return saveReceipt({
    ok: true,
    commandId: envelope.commandId,
    replayed: false,
    workspaceSeq: txOut.emittedEvent.workspaceSeq,
    data: { commentId: resolved.id, status: resolved.status },
  });
}
