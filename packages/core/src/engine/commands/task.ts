import type { CommandResult } from "../types.js";
import type { Body, CommandContext } from "./context.js";
import { type Task } from "@kipivo/protocol/domain";
import { redactSecrets } from "../../policy/index.js";
import { writableTarget } from "../bot-access.js";

export function createTask(scope: CommandContext, body: Body<"task.create">): CommandResult {
  const { ctx, envelope, nowIso, txOut, saveReceipt, bot, denied } = scope;
  const project = ctx.storage.projects.get(body.projectId);
  if (!project || project.workspaceId !== envelope.workspaceId) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: `Project ${body.projectId} not found in workspace ${envelope.workspaceId}`,
    };
  }
  if (!writableTarget(ctx, bot, project.id)) return denied;
  const modelSelectionMode = body.modelSelectionMode ?? (body.modelProfile ? "pinned" : "auto");
  const task: Task = {
    id: ctx.ids.next("task"),
    workspaceId: envelope.workspaceId,
    projectId: body.projectId,
    prompt: redactSecrets(body.prompt),
    ...(body.modelProfile ? { modelProfile: body.modelProfile } : {}),
    modelSelectionMode,
    createdAt: nowIso,
    updatedAt: nowIso,
    version: 1,
  };
  ctx.storage.tasks.insert(task);
  txOut.emittedEvent = ctx.storage.events.append({
    eventId: ctx.ids.next("ev"),
    workspaceId: envelope.workspaceId,
    at: nowIso,
    entityType: "task",
    entityId: task.id,
    kind: "task.created",
    version: task.version,
    payload: { task },
  });
  return saveReceipt({
    ok: true,
    commandId: envelope.commandId,
    replayed: false,
    workspaceSeq: txOut.emittedEvent.workspaceSeq,
    data: { taskId: task.id },
  });
}
