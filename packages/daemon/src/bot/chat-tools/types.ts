import type { Locale } from "../chat-language/input.js";
import type { Tool } from "@earendil-works/pi-ai";
import type { BotAutomation, BotAutomationInput } from "@kipivo/protocol/domain";

export interface BotChatAutomationPort {
  list(scope: { workspaceId: string; botId: string }): BotAutomation[];
  create(input: BotAutomationInput, options?: { allowPendingThread?: boolean }): BotAutomation;
}

export interface BotChatToolContext {
  locale?: Locale;
  workspaceId: string;
  botId: string;
  threadId?: string;
  allowPendingThread?: boolean;
  allowScheduleCreate: boolean;
  automations?: BotChatAutomationPort;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

type Args = Record<string, unknown>;
type ToolResult = { ok: boolean } & Record<string, unknown>;

export interface ChatTool {
  definition: Tool;
  guidance?: string;
  execute(args: Args, signal: AbortSignal): ToolResult | Promise<ToolResult>;
  direct?(args: Args, signal: AbortSignal, locale: Locale): Promise<string | undefined>;
}

// The model gets structured data; a deterministic shortcut renders the same
// result locally. Never parse a truncated model response back into an object.
export function defineChatTool<T extends ToolResult>(spec: {
  definition: Tool;
  guidance?: string;
  execute(args: Args, signal: AbortSignal): T | Promise<T>;
  render(data: T, locale: Locale, args: Args): string | undefined;
}): ChatTool {
  return {
    definition: spec.definition,
    guidance: spec.guidance,
    execute: spec.execute,
    async direct(args, signal, locale) {
      const data = await spec.execute(args, signal);
      signal.throwIfAborted();
      return spec.render(data, locale, args);
    },
  };
}
