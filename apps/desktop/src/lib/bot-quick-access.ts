import type { BotQuickAccess } from "@kipivo/protocol/domain";

export function quickEntries(data: BotQuickAccess, query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  function matches(...values: string[]) {
    const haystack = values.join(" ").toLowerCase();
    return terms.every((term) => haystack.includes(term));
  }
  return [
    ...data.runs
      .filter((r) => matches(r.botName, r.projectName, r.runId))
      .map((run) => ({ key: "run:" + run.runId, kind: "run" as const, ...run })),
    ...data.chats
      .filter((bot) => matches(bot.botName, bot.modelProfile, ...bot.folders))
      .map((bot) => ({ key: "chat:" + bot.botId, kind: "chat" as const, ...bot })),
  ];
}

export function quickShortcut(
  event: Pick<
    KeyboardEvent,
    | "key"
    | "ctrlKey"
    | "metaKey"
    | "shiftKey"
    | "altKey"
    | "isComposing"
    | "repeat"
    | "defaultPrevented"
  >,
) {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    !event.repeat &&
    !event.altKey &&
    !event.shiftKey &&
    Boolean(event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === "k"
  );
}
