import type { Bot, Run } from "@kipivo/protocol/domain";
import type { EngineContext } from "./types.js";

export function writableTarget(ctx: EngineContext, bot: Bot | undefined, projectId: string) {
  if (!bot) return true;
  if (bot.disabled) return false;
  const folder = bot.folders.find((p) => p.id === projectId);
  return folder?.access === "write" && ctx.botFolders?.valid(folder) === true;
}

// Re-evaluate the grant at each execution boundary, including outbox replays after a restart.
export function authorizedRun(
  ctx: EngineContext,
  run: Run,
  bot = ctx.storage.bots.forWorkspace(run.workspaceId),
) {
  return run.environment === bot?.environment && writableTarget(ctx, bot, run.projectId);
}
