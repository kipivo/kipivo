import type { ToolCall } from "@earendil-works/pi-ai";
import { createBotChatTools } from "../bot-chat-tools.js";
import type { BotChatToolContext } from "./types.js";

export function call(name: string, args: ToolCall["arguments"] = {}): ToolCall {
  return { type: "toolCall", id: `call_${name}`, name, arguments: args };
}

export function baseContext(overrides: Partial<BotChatToolContext> = {}): BotChatToolContext {
  return {
    workspaceId: "ws_1",
    botId: "bot_1",
    threadId: "thread_1",
    allowPendingThread: false,
    allowScheduleCreate: true,
    nowMs: () => Date.parse("2026-12-14T00:30:00Z"),
    ...overrides,
  };
}

export function testTools(overrides: Partial<BotChatToolContext> = {}) {
  const catalog = createBotChatTools(baseContext(overrides));
  return {
    ...catalog,
    ask: async (question: string, signal = AbortSignal.timeout(2000)) => {
      const outcome = await catalog.answerShortcut(question, signal);
      return "answer" in outcome ? outcome.answer : undefined;
    },
    invoke: (name: string, args: ToolCall["arguments"] = {}) =>
      catalog.execute(call(name, args), AbortSignal.timeout(2000)),
  };
}
