import { authorizedRun } from "./bot-access.js";
import type { CommandParams } from "./commands/context.js";
import type { CommandResult } from "./types.js";
import { createTask } from "./commands/task.js";
import { startRun, forkRun } from "./commands/run.js";
import { cancelRun, steerRun } from "./commands/run-control.js";
import { runCheck } from "./commands/check.js";
import { executeMerge } from "./commands/merge.js";
import { restoreCheckpoint } from "./commands/checkpoint.js";
import { openPty, operatePty } from "./commands/pty.js";
import { addComment, resolveComment } from "./commands/review.js";

/**
 * Executes validated CommandEnvelope bodies inside a single CQRS-Lite storage transaction.
 */
export function executeCommandBody(params: CommandParams): CommandResult {
  const { ctx, approvals, envelope } = params;
  const body = envelope.body;
  const bot = ctx.storage.bots.forWorkspace(envelope.workspaceId);
  const denied: CommandResult = {
    ok: false,
    commandId: envelope.commandId,
    code: "UNAUTHORIZED_SCOPE",
    message: "No permission for this execution target",
  };
  if (bot && body.type === "pty.open") return denied;
  if (
    body.type === "check.run" ||
    body.type === "merge.execute" ||
    body.type === "checkpoint.restore" ||
    body.type === "run.steer"
  ) {
    const target = ctx.storage.runs.get(body.runId);
    if (!target || target.workspaceId !== envelope.workspaceId || !authorizedRun(ctx, target, bot))
      return denied;
  }

  const scope = { ...params, bot, denied };
  switch (body.type) {
    case "task.create":
      return createTask(scope, body);
    case "run.start":
      return startRun(scope, body);
    case "run.fork":
      return forkRun(scope, body);
    case "run.cancel":
      return cancelRun(scope, body);
    case "run.steer":
      return steerRun(scope, body);
    case "approval.respond":
      return approvals.handleRespondCommand(params, body);
    case "check.run":
      return runCheck(scope, body);
    case "merge.execute":
      return executeMerge(scope, body);
    case "checkpoint.restore":
      return restoreCheckpoint(scope, body);
    case "pty.open":
      return openPty(scope, body);
    case "pty.write":
    case "pty.resize":
    case "pty.signal":
    case "pty.snapshot":
    case "pty.close":
      return operatePty(scope, body);
    case "review.comment.add":
      return addComment(scope, body);
    case "review.comment.resolve":
      return resolveComment(scope, body);
  }
}
