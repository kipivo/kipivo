import { createStore } from "zustand/vanilla";
import type {
  Bot,
  BotAttachment,
  BotThread,
  BotTurn,
  BotHistoryEntry,
} from "@kipivo/protocol/domain";
import type { TaskProposal } from "../lib/bot-types";
import type { botRequestError } from "../lib/bot-request-error";

type Tab =
  | "chat"
  | "folders"
  | "usage"
  | "mcp"
  | "skillCenter"
  | "knowledge"
  | "assistant"
  | "plans"
  | "automations"
  | "jobs"
  | "browser"
  | "memory"
  | "edit";

type Conversation = {
  bot?: Bot;
  thread?: string;
  threads: BotThread[];
  turns: BotHistoryEntry[];
  draft: string;
  choice: { selection: string; pinned: string };
  projectIds?: string[];
};
export type BotPaneData = Conversation & {
  bots: Bot[];
  creating: boolean;
  goalId?: string;
  assistantEvent?: string;
  tab: Tab;
  browserUrl: string;
  search: string;
  attachments: BotAttachment[];
  smart: boolean;
  proposal?: TaskProposal;
  busy: boolean;
  error?: ReturnType<typeof botRequestError> | "bot.error";
  more: boolean;
};

function updatedThreads(prev: BotThread[], turn: BotTurn) {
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
}

export function createBotPaneStore(assistantEvent?: string) {
  const store = createStore<BotPaneData>()(() => ({
    bots: [],
    creating: false,
    assistantEvent,
    tab: "chat",
    browserUrl: "",
    search: "",
    attachments: [],
    smart: false,
    busy: true,
    threads: [],
    turns: [],
    more: false,
    draft: "",
    choice: { selection: "", pinned: "" },
  }));
  const set = store.setState;
  return {
    store,
    begin: () => set({ busy: true, error: undefined }),
    end: () => set({ busy: false }),
    setError: (error: BotPaneData["error"]) => set({ error }),
    setBots: (value: Bot[] | ((prev: Bot[]) => Bot[])) =>
      set((s) => ({ bots: typeof value === "function" ? value(s.bots) : value })),
    updateBot: (bot: Bot) =>
      set((s) => ({ bot, bots: s.bots.map((item) => (item.id === bot.id ? bot : item)) })),
    setCreating: (creating: boolean) => set({ creating }),
    setGoalId: (goalId?: string) => set({ goalId }),
    setAssistantEvent: (assistantEvent?: string) => set({ assistantEvent }),
    setTab: (tab: Tab) => set({ tab }),
    setBrowserUrl: (browserUrl: string) => set({ browserUrl }),
    setSearch: (search: string) => set({ search }),
    setAttachments: (attachments: BotAttachment[]) => set({ attachments }),
    setSmart: (smart: boolean) => set({ smart }),
    setProposal: (proposal?: TaskProposal) => set({ proposal }),
    setDraft: (value: string | ((draft: string) => string)) =>
      set((s) => ({ draft: typeof value === "function" ? value(s.draft) : value })),
    setProjectIds: (projectIds?: string[]) => set({ projectIds }),
    setThreads: (threads: BotThread[]) => set({ threads }),
    setSelection: (selection: string) => set({ choice: { selection, pinned: "" } }),
    pinRevision: (choice: Conversation["choice"], pinned: string) =>
      set((s) => (s.choice === choice ? { choice: { ...choice, pinned } } : s)),
    restore: (conversation: Conversation) =>
      set({
        ...conversation,
        creating: !conversation.bot,
        more: conversation.turns.length === 12,
        goalId: undefined,
        browserUrl: "",
        attachments: [],
        tab: "chat",
        smart: false,
        search: "",
        proposal: undefined,
      }),
    suggest: (draft: string, projectId: string) =>
      set({
        error: undefined,
        attachments: [],
        smart: false,
        tab: "chat",
        draft,
        projectIds: [projectId],
        search: "",
      }),
    prepend: (page: BotHistoryEntry[]) =>
      set((s) => ({ turns: [...page, ...s.turns], more: page.length === 12 })),
    mergeHistory: (page: BotHistoryEntry[]) =>
      set((s) => {
        const last = page.at(-1);
        if (
          !last ||
          s.busy ||
          !s.thread ||
          !s.bot ||
          page.some(
            (item) =>
              item.workspaceId !== s.bot?.workspaceId ||
              item.botId !== s.bot?.id ||
              item.threadId !== s.thread,
          )
        )
          return s;
        const anchor = s.turns.at(-1);
        const index = page.findIndex((item) => item.id === anchor?.id);
        if (
          index === page.length - 1 ||
          (index < 0 && anchor && last.createdAt <= anchor.createdAt)
        )
          return s;
        // If the entire newest page arrived while away, page back from it instead
        // of presenting a discontinuous timeline.
        return {
          turns: index < 0 ? page : [...s.turns, ...page.slice(index + 1)],
          more: index < 0 ? page.length === 12 : s.more,
          threads: updatedThreads(s.threads, last),
        };
      }),
    append: (turn: BotTurn, draft: string) =>
      set((s) => ({
        draft,
        smart: false,
        attachments: [],
        search: "",
        thread: turn.threadId,
        turns: s.turns.some((item) => item.id === turn.id) ? s.turns : [...s.turns, turn],
        threads: updatedThreads(s.threads, turn),
      })),
    attachRun: (turnId: string, runId: string) =>
      set((s) => ({
        turns: s.turns.map((item) => (item.id === turnId ? { ...item, runId } : item)),
      })),
  };
}
export type BotPaneStore = ReturnType<typeof createBotPaneStore>;
