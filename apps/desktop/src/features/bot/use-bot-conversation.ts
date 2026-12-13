import type { CoreRpcClient } from "@kipivo/client";
import type { Bot, BotHistoryEntry, BotThread } from "@kipivo/protocol/domain";
import type { BotPaneStore } from "../../stores/bot-pane-store";
import { useRef } from "react";
import { assistantFolders } from "../../lib/assistant-inbox";
import { resumeFolderSelection, restoreFolderSelection } from "../../lib/bot-scope";

export function readSelection(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

type AssistantDraft = { draft?: string; projectId?: string };

export function useBotConversation(
  rpc: CoreRpcClient,
  selectionKey: string,
  {
    pane,
    onSwitch,
  }: { pane: BotPaneStore; onSwitch: (bot: Bot | undefined, focus: boolean) => void },
) {
  // A newer navigation supersedes any older history or pagination response.
  const navigation = useRef(0);
  function switchTo(
    next: Bot | undefined,
    list: BotThread[],
    id?: string,
    items: BotHistoryEntry[] = [],
    assistant?: AssistantDraft,
  ) {
    navigation.current++;
    const key = next && !next.disabled ? `${selectionKey}.${next.id}.${id ?? ""}` : undefined;
    const saved = key ? readSelection(key + ".draft") : null;
    if (assistant?.draft && saved) throw new Error("BOT_DRAFT_BUSY");
    const encoded = key ? readSelection(key + ".folders") : null;
    let projectIds =
      next && key ? resumeFolderSelection(next, encoded, id, items.at(-1), !!saved) : undefined;
    if (assistant && next) {
      if (assistant.draft)
        projectIds = assistantFolders(
          assistant.projectId,
          encoded ? restoreFolderSelection(next, encoded) : undefined,
        );
      else if (!encoded && !saved) projectIds = [];
    }
    pane.restore({
      bot: next,
      threads: list,
      thread: id,
      turns: items,
      draft: assistant?.draft || saved || "",
      choice: { selection: key ? (readSelection(key + ".model") ?? "") : "", pinned: "" },
      projectIds,
    });
    onSwitch(next, !!assistant?.draft);
  }
  async function load(next?: Bot, selected?: string, assistant?: AssistantDraft) {
    const request = ++navigation.current;
    if (next?.disabled) {
      switchTo(next, []);
      return;
    }
    const list = next
      ? await rpc.bots.threads({ workspaceId: next.workspaceId, botId: next.id })
      : [];
    if (request !== navigation.current) return;
    if (selected && !list.some((item) => item.threadId === selected))
      throw new Error("THREAD_NOT_FOUND");
    const preferred = selected ?? (next && readSelection(`${selectionKey}.${next.id}`));
    const id =
      preferred === ""
        ? undefined
        : (list.find((item) => item.threadId === preferred)?.threadId ?? list[0]?.threadId);
    const items =
      next && id
        ? await rpc.bots.history({ workspaceId: next.workspaceId, botId: next.id, threadId: id })
        : [];

    if (request === navigation.current) switchTo(next, list, id, items, assistant);
  }
  async function older(bot: Bot) {
    const { thread, more, turns } = pane.store.getState();
    if (!thread || !more) return;
    const request = navigation.current;
    const page = await rpc.bots.history({
      workspaceId: bot.workspaceId,
      botId: bot.id,
      threadId: thread,
      before: turns[0]?.id,
    });
    if (request !== navigation.current) return;
    pane.prepend(page);
  }
  return { switchTo, load, older };
}
