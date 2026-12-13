import type { CoreRpcClient } from "@kipivo/client";
import type { Bot } from "@kipivo/protocol/domain";

export type BotPanelProps = {
  rpc: CoreRpcClient;
  bot: Bot;
  busy: boolean;
  perform: (action: () => Promise<void>) => Promise<void>;
};
export const field =
  "w-full min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-sm";
export const scopeOf = (bot: Bot) => ({ workspaceId: bot.workspaceId, botId: bot.id });
