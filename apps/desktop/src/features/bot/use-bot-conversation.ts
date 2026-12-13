import type { CoreRpcClient } from "@kipivo/client";
import type { Bot, BotHistoryEntry, BotThread, BotTurn } from "@kipivo/protocol/domain";
import { useState, useRef } from "react";
import { assistantFolders } from "../../lib/assistant-inbox";
import { resumeFolderSelection, restoreFolderSelection } from "../../lib/bot-scope";

export function readSelection(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

type RestoredDraft = { text: string; selection: string; projectIds?: string[]; focus: boolean };
type AssistantDraft = { draft?: string; projectId?: string };

export function useBotConversation(
  rpc: CoreRpcClient,
  selectionKey: string,
  onSwitch: (bot: Bot | undefined, draft: RestoredDraft) => void,
) {
  const [threads, setThreads] = useState<BotThread[]>([]);
  const [thread, setThread] = useState<string>();
  const [turns, setTurns] = useState<BotHistoryEntry[]>([]);
  const [more, setMore] = useState(false);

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
    setThreads(list);
    setThread(id);
    setTurns(items);
    setMore(items.length === 12);

    onSwitch(next, {
      text: assistant?.draft || saved || "",
      selection: key ? (readSelection(key + ".model") ?? "") : "",
      projectIds,
      focus: !!assistant?.draft,
    });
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
    if (!thread || !more) return;
    const request = navigation.current;
    const page = await rpc.bots.history({
      workspaceId: bot.workspaceId,
      botId: bot.id,
      threadId: thread,
      before: turns[0]?.id,
    });
    if (request !== navigation.current) return;
    setTurns((prev) => [...page, ...prev]);
    setMore(page.length === 12);
  }
  function append(turn: BotTurn) {
    setThread(turn.threadId);
    setTurns((prev) => (prev.some((item) => item.id === turn.id) ? prev : [...prev, turn]));
    setThreads((prev) => {
      const entry: BotThread = prev.find((item) => item.threadId === turn.threadId) ?? {
        workspaceId: turn.workspaceId,
        botId: turn.botId,
        threadId: turn.threadId,
        title: turn.question.slice(0, 60),
        updatedAt: turn.createdAt,
      };
      return [
        { ...entry, updatedAt: turn.createdAt },
        ...prev.filter((item) => item.threadId !== turn.threadId),
      ].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    });
  }
  function attachRun(turnId: string, runId: string) {
    setTurns((prev) => prev.map((item) => (item.id === turnId ? { ...item, runId } : item)));
  }
  return { threads, setThreads, thread, turns, more, switchTo, load, older, append, attachRun };
}
