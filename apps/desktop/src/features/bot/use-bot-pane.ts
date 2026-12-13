import { useBotConversation, readSelection } from "./use-bot-conversation";
import { type TaskProposal } from "./bot-task-confirmation";
import type { SendDirective } from "./bot-actions";
import { useBotDelivery } from "./use-bot-delivery";
import { useBotDraft } from "./use-bot-draft";
import { botRequestError } from "./bot-request-error";

import { botSelectionKey, forgetBotPreferences, saveChatDraft } from "../../lib/bot-drafts";
import type { ToolCallCard } from "@kipivo/features/stream";
import type { BotDestination } from "./bot-quick-access";
import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import { selectedFolders, taskFolder } from "../../lib/bot-scope";
import type {
  Approval,
  Bot,
  BotQuestion,
  BotConfig,
  BotAttachment,
  Run,
} from "@kipivo/protocol/domain";
import { useEffect, useMemo, useRef, useState } from "react";

export type BotPaneProps = {
  rpc: CoreRpcClient;
  destination?: BotDestination;
  userId: string;
  onActivate: (workspaceId: string, runId?: string) => void;
  profiles: Profiles;
  runs: Run[];
  toolCardsByRun: Record<string, ToolCallCard[]>;
  approvals: Approval[];
  onRespond: (approval: Approval, decision: "allow" | "deny") => Promise<void>;
  onSteer: SendDirective;
  onCancelRun: (run: Pick<Run, "id" | "version">) => Promise<void>;
  onVisibleRuns: (ids: ReadonlySet<string>) => void;
  onRefresh: () => void;
  onRun: (runId: string) => void;
  onSettings: () => void;
};
interface BotControls extends Pick<BotPaneProps, "rpc" | "onRefresh"> {
  busy: boolean;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
}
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
type Profiles = Awaited<ReturnType<CoreRpcClient["providers"]["list"]>>;

export function useBotPane({
  destination,
  rpc,
  userId,
  onActivate,
  profiles,
  runs,
  toolCardsByRun,
  approvals,
  onRespond,
  onCancelRun,
  onSteer,
  onVisibleRuns,
  onRefresh,
  onRun,
  onSettings,
}: BotPaneProps) {
  const t = useTranslations();
  const [bots, setBots] = useState<Bot[]>([]);
  const [bot, setBot] = useState<Bot>();
  const [creating, setCreating] = useState(false);
  const [goalId, setGoalId] = useState<string>();
  const [assistantEvent, setAssistantEvent] = useState(destination?.assistantEventId);
  const [tab, setTab] = useState<Tab>("chat");
  const [browserUrl, setBrowserUrl] = useState("");
  const [search, setSearch] = useState("");
  const selectionKey = botSelectionKey(userId);
  const delivery = useBotDelivery(rpc, selectionKey);
  const { pending, follow, partial, retry } = delivery;
  const [attachments, setAttachments] = useState<BotAttachment[]>([]);
  const [smart, setSmart] = useState(false);
  const [proposal, setProposal] = useState<TaskProposal>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<ReturnType<typeof botRequestError> | "bot.error">();
  const composer = useRef<HTMLTextAreaElement>(null);
  const focusOnOpen = useRef(!!destination && !destination.runId && !destination.threadId);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (focusOnOpen.current && !busy && composer.current) {
      focusOnOpen.current = false;
      composer.current.focus();
    }
  }, [busy, bot?.id]);

  const { thread, threads, setThreads, turns, switchTo, load, more, older, append, attachRun } =
    useBotConversation(rpc, selectionKey, (next, restored) => {
      if (!mounted.current) return;
      delivery.reset();
      setGoalId(undefined);
      setBrowserUrl("");
      setBot(next);
      setAttachments([]);
      setSelection(restored.selection);
      if (next) onActivate(next.workspaceId);
      setTab("chat");
      setProjectIds(restored.projectIds);
      setDraft(restored.text);
      if (restored.focus) focusOnOpen.current = true;
      setSmart(false);
      setSearch("");
      setProposal(undefined);
      setCreating(!next);
    });
  const last = turns.at(-1);
  const workspaceId = bot?.workspaceId ?? "";
  const profile = profiles.find((p) => p.name === bot?.modelProfile);
  const models = profiles
    .filter((p) => p.hasApiKey)
    .map((p) => ({
      name: p.name,
      modelId: p.modelId,
      modelRevision: p.modelRevision,
      origin: p.baseUrl ? new URL(p.baseUrl).origin : p.provider,
    }));
  const {
    draftKey,
    draft,
    setDraft,
    projectIds,
    setProjectIds,
    rebindFolders,
    selection,
    setSelection,
    chat,
  } = useBotDraft(selectionKey, bot, thread, models);
  const included = bot ? selectedFolders(bot, projectIds) : [];
  const scope = { workspaceId, botId: bot?.id ?? "" };
  const linked = useMemo(
    () =>
      new Set(
        creating || tab !== "chat" ? [] : turns.flatMap((turn) => (turn.runId ? [turn.runId] : [])),
      ),
    [turns, creating, tab],
  );

  useEffect(() => {
    onVisibleRuns(linked);
    return () => onVisibleRuns(new Set());
  }, [linked, onVisibleRuns]);

  async function perform<T>(action: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(undefined);
    try {
      return await action();
    } catch (cause) {
      setError(botRequestError(cause) ?? "bot.error");
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    const items = await rpc.bots.list({});
    setBots(items);
    if (destination && !bot) {
      const targetBot = items.find(
        (item) => item.id === destination.botId && item.workspaceId === destination.workspaceId,
      );
      if (!targetBot || targetBot.disabled) throw new Error("BOT_DISABLED");
      if (
        destination.projectId &&
        !targetBot.folders.some((folder) => folder.id === destination.projectId)
      )
        throw new Error("BOT_FOLDER_INVALID");
      if (destination.runId) {
        const current = await rpc.runs.list({ workspaceId: targetBot.workspaceId });
        if (
          !current.some((r) => r.id === destination.runId && r.projectId === destination.projectId)
        )
          throw new Error("BOT_REQUEST_CONFLICT");
        if (mounted.current) onActivate(targetBot.workspaceId, destination.runId);
        return;
      }
      await load(targetBot, destination.threadId);
      if (destination.followRun && destination.projectId && destination.threadId) {
        const entry = await rpc.botWorkbench.result({
          workspaceId: targetBot.workspaceId,
          botId: targetBot.id,
          runId: destination.followRun,
        });
        if (entry.recovery.threadId !== destination.threadId) throw Error("BOT_REQUEST_CONFLICT");
        const projectId = destination.projectId;
        const runId = destination.followRun;
        const existing = readSelection(
          `${selectionKey}.${targetBot.id}.${destination.threadId}.draft`,
        );
        if (!existing) {
          setDraft(t("preview.resume", { run: runId }));
          setProjectIds([projectId]);
        }
      }
      if (destination.tab) setTab(destination.tab);
      if (destination.tab === "jobs") setGoalId(destination.goalId);
      return;
    }
    const id = bot?.id ?? readSelection(selectionKey);
    const found = items.find((item) => item.id === id);
    await load(found ?? items.find((item) => !item.disabled) ?? items[0]);
  }
  useEffect(() => {
    void perform(refresh);
  }, [rpc]);

  function updateBot(saved: Bot) {
    setBot(saved);
    setBots((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
    rebindFolders(saved);
    if (!saved.folders.length) setSearch("");
    if (
      proposal &&
      (!taskFolder(saved, proposal.projectId) ||
        bot?.modelProfile !== saved.modelProfile ||
        bot?.environment !== saved.environment)
    )
      setProposal(undefined);
    onRefresh();
  }

  async function save(config: BotConfig) {
    if (creating) {
      const next = await rpc.bots.create(config);
      setBots((prev) => [next, ...prev]);
      switchTo(next, []);
    } else {
      updateBot(await rpc.bots.update({ ...scope, ...config, expectedSkills: bot?.skills }));
      setTab("chat");
    }
  }

  async function changed(next?: Bot) {
    if (!bot) return;
    if (!next) {
      try {
        forgetBotPreferences(localStorage, selectionKey, bot.id);
      } catch {
        /* Local state may be unavailable. */
      }
      const rest = bots.filter((item) => item.id !== bot.id);
      setBots(rest);
      switchTo(undefined, []);
      await load(rest.find((item) => !item.disabled) ?? rest[0]);
      return;
    }
    setBots((prev) => [next, ...prev.filter((item) => item.id !== next.id)]);
    await load(next);
  }
  function openThread(id: string) {
    if (bot) void perform(() => load(bot, id));
  }
  function suggest(prompt: string, projectId: string) {
    if (!bot || busy || pending || proposal || follow.text) return;
    delivery.discard(bot.id, thread);
    setError(undefined);
    setAttachments([]);
    setSmart(false);
    setTab("chat");
    setDraft(prompt);
    setProjectIds([projectId]);
    setSearch("");
    composer.current?.focus();
  }
  const reportActions = {
    rpc,
    threadId: thread,
    onThread: openThread,
    onTask: busy || pending || proposal || follow.text ? undefined : suggest,
    onRun,
  };
  function compose(): Omit<BotQuestion, "requestId"> {
    const folders = included.map((item) => item.id);
    return {
      ...scope,
      smartSearch: smart && !search.trim() && folders.length > 0,
      attachments: attachments.length ? attachments : undefined,
      ...chat.input,
      threadId: thread,
      question: draft.trim(),
      search: folders.length ? search.trim() || undefined : undefined,
      projectIds: folders,
    };
  }
  async function ask(contextDigest?: string) {
    if (!bot || !chat.model || !draft.trim() || busy) return false;
    focusOnOpen.current = true;
    return delivery.send(
      { ...compose(), contextDigest },
      chat.model,
      mounted,
      (turn, nextDraft, startedThread) => {
        // The first turn moves to a new storage key. Subsequent turns are
        // already covered by the active thread's draft effect.
        if (startedThread) {
          try {
            saveChatDraft(localStorage, draftKey, thread, "", selection);
          } catch {
            /* optional */
          }
        }
        setSmart(false);
        setAttachments([]);
        setSearch("");
        append(turn);
        setDraft(nextDraft);
      },
      setSelection,
    );
  }
  const controls: BotControls = { perform, busy, rpc, onRefresh };
  return {
    error,
    t,
    creating,
    rpc,
    profiles,
    busy,
    perform,
    save,
    onSettings,
    bot,
    setCreating,
    changed,
    profile,
    tab,
    setGoalId,
    setBrowserUrl,
    setAssistantEvent,
    setTab,
    setError,
    updateBot,
    onRun,
    threads,
    thread,
    goalId,
    bots,
    load,
    scope,
    userId,
    browserUrl,
    draft,
    attachments,
    proposal,
    setDraft,
    setProjectIds,
    setSearch,
    setSmart,
    destination,
    assistantEvent,
    follow,
    reportActions,
    included,
    sidebar: {
      controls,
      refresh,
      setCreating,
      setError,
      bots,
      creating,
      bot,
      load,
      switchTo,
      threads,
      thread,
      openThread,
      setThreads,
    },
    conversation: bot
      ? {
          controls,
          last,
          bot,
          setTab,
          setGoalId,
          onRun,
          thread,
          more,
          older,
          turns,
          pending,
          userId,
          runs,
          approvals,
          toolCardsByRun,
          onSteer,
          onCancelRun,
          onRespond,
          bots,
          models,
          profile,
          proposal,
          draft,
          attachments,
          search,
          smart,
          setDraft,
          composer,
          setBrowserUrl,
          load,
          setProjectIds,
          setSelection,
          setSearch,
          setSmart,
          setError,
          setProposal,
          partial,
          draftKey,
          reportActions,
        }
      : null,
    composer: bot
      ? {
          controls,
          proposal,
          bot,
          setProposal,
          profile,
          onRun,
          attachRun,
          projectIds,
          included,
          setProjectIds,
          search,
          setSearch,
          setSmart,
          smart,
          attachments,
          setAttachments,
          models,
          selection,
          setSelection,
          setError,
          composer,
          scope,
          draft,
          thread,
          chat,
          setDraft,
          delivery,
          turns,
          retry,
          pending,
          setTab,
          follow,
          compose,
          ask,
          draftKey,
          error,
          onSettings,
        }
      : null,
  };
}
export type BotPaneState = ReturnType<typeof useBotPane>;
