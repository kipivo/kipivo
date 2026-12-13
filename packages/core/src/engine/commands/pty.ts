import type { CommandResult } from "../types.js";
import type { Body, CommandContext } from "./context.js";
import { type PtySession } from "@kipivo/protocol/domain";
import { type CoreToRunnerMessage } from "@kipivo/protocol/runner";

export function openPty(scope: CommandContext, body: Body<"pty.open">): CommandResult {
  const { ctx, envelope, nowIso, txOut, saveReceipt, denied } = scope;
  const project = ctx.storage.projects.get(body.projectId);
  if (!project || project.workspaceId !== envelope.workspaceId) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: `Project ${body.projectId} not found`,
    };
  }
  const run = body.runId ? ctx.storage.runs.get(body.runId) : null;
  if (
    body.runId &&
    (!run ||
      run.workspaceId !== envelope.workspaceId ||
      run.projectId !== project.id ||
      run.environment)
  )
    return denied;
  const ptyId = ctx.ids.next("pty");
  const cwd = run?.worktreePath ?? project.rootPath;
  const pty: PtySession = {
    id: ptyId,
    workspaceId: envelope.workspaceId,
    ...(run ? { runId: run.id } : {}),
    owner: body.owner,
    cols: body.cols,
    rows: body.rows,
    cwd,
    active: true,
    createdAt: nowIso,
  };
  ctx.storage.ptys.insert(pty);
  txOut.emittedEvent = ctx.storage.events.append({
    eventId: ctx.ids.next("ev"),
    workspaceId: envelope.workspaceId,
    at: nowIso,
    entityType: "pty",
    entityId: pty.id,
    kind: "pty.opened",
    version: 1,
    payload: { pty },
  });
  const openMsg: CoreToRunnerMessage = {
    type: "pty.open",
    ptyId,
    ...(run ? { executionId: run.executionId } : {}),
    owner: body.owner,
    cwd,
    cols: body.cols,
    rows: body.rows,
    ...(body.command ? { command: body.command } : {}),
  };
  ctx.storage.outbox.enqueue({
    dedupeKey: `pty.open:${ptyId}`,
    kind: "runner.send",
    payload: openMsg,
    nowIso,
  });
  return saveReceipt({
    ok: true,
    commandId: envelope.commandId,
    replayed: false,
    workspaceSeq: txOut.emittedEvent.workspaceSeq,
    data: { ptyId },
  });
}

export function operatePty(
  scope: CommandContext,
  body: Body<"pty.write" | "pty.resize" | "pty.signal" | "pty.snapshot" | "pty.close">,
): CommandResult {
  const { ctx, envelope, nowIso, txOut, saveReceipt } = scope;
  const pty = ctx.storage.ptys.get(body.ptyId);
  if (!pty?.active || pty.workspaceId !== envelope.workspaceId) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: `PTY session ${body.ptyId} not found`,
    };
  }
  let runnerMsg: CoreToRunnerMessage;
  if (body.type === "pty.write") {
    runnerMsg = { type: "pty.write", ptyId: body.ptyId, dataBase64: body.dataBase64 };
  } else if (body.type === "pty.resize") {
    ctx.storage.ptys.update({ id: body.ptyId, patch: { cols: body.cols, rows: body.rows } });
    runnerMsg = {
      type: "pty.resize",
      ptyId: body.ptyId,
      cols: body.cols,
      rows: body.rows,
    };
  } else if (body.type === "pty.signal") {
    runnerMsg = { type: "pty.signal", ptyId: body.ptyId, signal: body.signal };
  } else if (body.type === "pty.snapshot") {
    runnerMsg = { type: "pty.snapshot.request", ptyId: body.ptyId };
  } else {
    ctx.storage.ptys.update({ id: body.ptyId, patch: { active: false } });
    runnerMsg = { type: "pty.close", ptyId: body.ptyId };
  }
  txOut.emittedEvent = ctx.storage.events.append({
    eventId: ctx.ids.next("ev"),
    workspaceId: envelope.workspaceId,
    at: nowIso,
    entityType: "pty",
    entityId: body.ptyId,
    kind: body.type,
    version: 1,
    payload: { ptyId: body.ptyId },
  });
  ctx.storage.outbox.enqueue({
    dedupeKey: `pty:${body.type}:${envelope.commandId}`,
    kind: "runner.send",
    payload: runnerMsg,
    nowIso,
  });
  return saveReceipt({
    ok: true,
    commandId: envelope.commandId,
    replayed: false,
    workspaceSeq: txOut.emittedEvent.workspaceSeq,
    data: { ptyId: body.ptyId },
  });
}
