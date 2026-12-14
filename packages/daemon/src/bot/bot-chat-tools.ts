import { validateToolArguments } from "@earendil-works/pi-ai";
import { shortcutCall } from "./chat-language/intent.js";
import { replyLocale } from "./chat-language/input.js";
import { messages } from "./chat-language/messages.js";
import { redactSecrets } from "@kipivo/core";
import { chatCatalog, type PiGroup } from "../adapters/pi-catalog.js";
import { currentTimeTool } from "./chat-tools/current-time.js";
import { exchangeRateTool } from "./chat-tools/exchange-rate.js";
import { scheduledTools } from "./chat-tools/scheduled-tasks.js";
import { weatherTool } from "./chat-tools/weather.js";
import type { BotChatToolContext, ChatTool, ShortcutOutcome } from "./chat-tools/types.js";

function builtins(ctx: BotChatToolContext): ChatTool[] {
  return [currentTimeTool(ctx), weatherTool(ctx), exchangeRateTool(ctx), ...scheduledTools(ctx)];
}

function asPiGroup(tool: ChatTool): PiGroup {
  return {
    tools: [tool.definition],
    async execute(call, signal) {
      try {
        const result = await tool.execute(call.arguments, signal);
        return { text: redactSecrets(JSON.stringify(result)).slice(0, 6000) };
      } catch (err) {
        signal.throwIfAborted();
        const message = err instanceof Error ? err.message : "Tool execution failed.";
        return {
          isError: true,
          text: JSON.stringify({ ok: false, error: redactSecrets(message).slice(0, 300) }),
        };
      }
    },
  };
}

// Bind capabilities once per request. A disabled tool has no handler, shortcut or prompt.
export function createBotChatTools(ctx?: BotChatToolContext, extensions?: PiGroup) {
  const active = ctx ? builtins(ctx) : [];
  const groups = active.map(asPiGroup);
  if (ctx && extensions) groups.push(extensions);
  return {
    ...chatCatalog(groups),
    guidance: active.flatMap((tool) => (tool.guidance ? [tool.guidance] : [])),
    async answerShortcut(question: string, signal: AbortSignal): Promise<ShortcutOutcome> {
      signal.throwIfAborted();
      if (!active.length) return { kind: "miss" };
      const locale = ctx?.locale ?? replyLocale(question, []);
      const call = shortcutCall(question, locale);
      if (!call) return { kind: "miss" };
      const tool = active.find((item) => item.definition.name === call.name);
      if (!tool?.direct) return { kind: "miss" };
      try {
        const args = validateToolArguments(tool.definition, call);
        const result = await tool.direct(args, signal, locale);
        return "answer" in result ? { ...result, answer: redactSecrets(result.answer) } : result;
      } catch {
        signal.throwIfAborted();
        // Provider failure cannot be fixed by reinterpreting an explicit command.
        // Never retry a write or send a potentially saved draft to the model.
        const copy = messages[locale];
        return {
          kind: "service_error",
          answer: call.name === "create_reminder" ? copy.failed : copy.unavailable,
        };
      }
    },
  };
}
