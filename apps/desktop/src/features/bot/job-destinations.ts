import type { Bot } from "@kipivo/protocol/domain";

export function destinations(bot?: Bot) {
  return bot && bot.environment !== "remote"
    ? bot.folders.filter((f) => f.workspaceId === bot.workspaceId && f.access === "write")
    : [];
}
