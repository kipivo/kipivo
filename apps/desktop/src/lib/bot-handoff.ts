import type { Bot, BotQuestion } from "@kipivo/protocol/domain";
import type { ChatModel } from "./bot-chat-model";

export function reviewRequest(
  bot: Bot,
  model: ChatModel,
  requestId: string,
  question: string,
): BotQuestion {
  if (bot.disabled || bot.modelProfile !== model.name || !question.trim() || question.length > 8000)
    throw new Error("BOT_MODEL_CHANGED");
  return {
    workspaceId: bot.workspaceId,
    botId: bot.id,
    requestId,
    question: question.trim(),
    projectIds: [],
    modelProfile: model.name,
    modelRevision: model.modelRevision,
  };
}

// A shortcut only pre-fills the browser form. Its native policy, preview and
// per-action approval still decide whether the destination may be visited.
export function reviewableLinks(text: string) {
  const links = new Set<string>();
  for (const [raw] of text.matchAll(/https:\/\/[^\s<>"'\x60()[\]{}，。；！？]+/giu)) {
    if (raw.length > 2048) continue;
    try {
      const url = new URL(raw.replace(/[.,;!]+$/u, ""));
      if (
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        !url.port &&
        url.hostname.includes(".")
      )
        links.add(url.href);
    } catch {
      /* ignore malformed links */
    }
    if (links.size === 5) break;
  }
  return [...links];
}
