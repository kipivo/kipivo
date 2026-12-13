import { useBotConversation, readSelection } from "./use-bot-conversation";
import { BotTaskConfirmation, type TaskProposal } from "./bot-task-confirmation";
import { BotHistory } from "./bot-history";
import { PendingMemories } from "./bot-run-card";
import { ContextPreview } from "./bot-context-preview";
import { BotAssistantPane } from "../assistant/bot-assistant";
import { BotConsult, UsageLine } from "./bot-consult";
import type { SendDirective } from "./bot-actions";
import { BotComposer, FollowUpEditor } from "./bot-chat-controls";
import { useBotDelivery } from "./use-bot-delivery";
import { WaitingForReply } from "./bot-reply";
import { BotChatModel } from "./bot-chat-model";
import { useBotDraft } from "./use-bot-draft";
import { botRequestError } from "./bot-request-error";
import { BotActions, ThreadList, BotMemoriesPanel } from "./bot-library";
import { BotUsagePane, BotThreadSummary, BotSuggestions } from "./bot-usage";
import { BotAttachments } from "./bot-attachments";
import { BotMcpPane } from "./bot-mcp";
import { BotSkillsPane } from "./bot-skills";
import { BotKnowledgePane } from "./bot-knowledge";
import { BotAutomationsPane } from "./bot-automations";
import { JobUpdates } from "./bot-job-board";
import { BotJobsPane } from "./bot-jobs";

import { botSelectionKey, forgetBotPreferences, saveChatDraft } from "../../lib/bot-drafts";
import type { ToolCallCard } from "@kipivo/features/stream";
import type { BotDestination } from "./bot-quick-access";
import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import { BotBrowser, BotEditor, BotFolders, botField as field } from "./bot-settings";
import { BotPlansPane, BotReports } from "./bot-plans";
import { selectedFolders, taskFolder } from "../../lib/bot-scope";
import type {
  Approval,
  Bot,
  BotQuestion,
  BotConfig,
  BotAttachment,
  Run,
} from "@kipivo/protocol/domain";
import { Button, MessageList } from "@kipivo/ui/web";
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

export function BotPane({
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
  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border border-border bg-card">
      <aside className="flex w-56 shrink-0 flex-col gap-2 overflow-auto border-r border-border bg-muted/20 p-3">
        <div className="flex items-center justify-between">
          <strong className="text-sm">{t("bot.title")}</strong>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              onRefresh();
              void perform(refresh);
            }}
          >
            {t("common.refresh")}
          </Button>
        </div>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setCreating(true);
            setError(undefined);
          }}
        >
          {t("bot.add")}
        </Button>
        {bots.map((b) => (
          <Button
            key={b.id}
            size="sm"
            className="justify-start"
            variant={!creating && b.id === bot?.id ? "primary" : "ghost"}
            disabled={busy}
            onClick={() => void perform(() => load(b))}
          >
            {b.avatar && (
              <span aria-hidden="true" className="mr-1.5 max-w-12 truncate">
                {b.avatar}
              </span>
            )}
            <span className="truncate">{b.name}</span>
            {b.disabled && <span className="ml-auto text-xs">{t("library.disabled")}</span>}
          </Button>
        ))}
        {bot && !bot.disabled && !creating && (
          <>
            <hr className="my-1 border-border" />
            <Button size="sm" disabled={busy} onClick={() => switchTo(bot, threads)}>
              {t("bot.new")}
            </Button>
            <ThreadList
              key={bot.id}
              bot={bot}
              rpc={rpc}
              busy={busy}
              perform={perform}
              list={threads}
              active={thread}
              onOpen={openThread}
              onChanged={(items) => {
                if (thread && !items.some((item) => item.threadId === thread)) switchTo(bot, items);
                else setThreads(items);
              }}
            />
          </>
        )}
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {error && error !== "assistant.ops.stale" && (
          <p role="alert" className="px-5 pt-3 text-xs text-destructive">
            {t(error)}
          </p>
        )}
        {creating ? (
          <BotEditor
            rpc={rpc}
            profiles={profiles}
            busy={busy}
            onSave={(config) => void perform(() => save(config))}
            onSettings={onSettings}
            onCancel={bot ? () => setCreating(false) : undefined}
          />
        ) : bot?.disabled ? (
          <BotActions
            key={bot.id}
            bot={bot}
            rpc={rpc}
            busy={busy}
            perform={perform}
            onChanged={changed}
          />
        ) : bot ? (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3 text-xs">
              <strong className="max-w-48 truncate text-sm">
                {bot.avatar} {bot.name}
              </strong>
              <span
                className="mr-auto max-w-44 truncate text-muted-foreground"
                title={profile?.baseUrl ?? profile?.provider}
              >
                {t("studio.defaultModel")} · {bot.modelProfile}
              </span>
              {(
                [
                  "chat",
                  "folders",
                  "knowledge",
                  "assistant",
                  "plans",
                  "automations",
                  "jobs",
                  "browser",
                  "skillCenter",
                  "usage",
                  "mcp",
                  "memory",
                  "edit",
                ] as const
              ).map((item) => (
                <Button
                  key={item}
                  size="sm"
                  variant={tab === item ? "secondary" : "ghost"}
                  aria-pressed={tab === item}
                  disabled={busy}
                  onClick={() => {
                    setGoalId(undefined);
                    setBrowserUrl("");
                    setAssistantEvent(undefined);
                    setTab(item);
                    setError(undefined);
                  }}
                >
                  {t(
                    item === "assistant"
                      ? "assistant.title"
                      : item === "jobs"
                        ? "library.jobs"
                        : item === "mcp"
                          ? "tools.mcp"
                          : `bot.${item}`,
                  )}
                  {item === "folders" && ` (${bot.folders.length})`}
                </Button>
              ))}
            </div>
            {tab === "edit" ? (
              <>
                <BotActions
                  key={bot.id}
                  bot={bot}
                  rpc={rpc}
                  busy={busy}
                  perform={perform}
                  onChanged={changed}
                />
                <BotEditor
                  rpc={rpc}
                  bot={bot}
                  profiles={profiles}
                  busy={busy}
                  onSave={(config) => void perform(() => save(config))}
                  onSettings={onSettings}
                  onCancel={() => setTab("chat")}
                />
              </>
            ) : tab === "usage" ? (
              <BotUsagePane key={bot.id} bot={bot} rpc={rpc} />
            ) : tab === "mcp" ? (
              <BotMcpPane key={bot.id} bot={bot} rpc={rpc} />
            ) : tab === "skillCenter" ? (
              <BotSkillsPane
                key={bot.id}
                rpc={rpc}
                bot={bot}
                busy={busy}
                perform={perform}
                onChange={updateBot}
                onRun={onRun}
                onMemory={() => setTab("memory")}
                onAutomations={() => setTab("automations")}
              />
            ) : tab === "knowledge" ? (
              <BotKnowledgePane bot={bot} rpc={rpc} key={bot.id} />
            ) : tab === "automations" ? (
              <BotAutomationsPane
                bot={bot}
                rpc={rpc}
                key={bot.id}
                threads={threads}
                threadId={thread}
                onRun={onRun}
              />
            ) : tab === "jobs" ? (
              <BotJobsPane
                initialJobId={goalId}
                key={bot.id}
                rpc={rpc}
                bot={bot}
                threadId={thread}
                onRun={onRun}
                onOpen={(id: string, threadId: string) =>
                  void perform(async () => {
                    const dest = bots.find((item) => item.id === id);
                    if (!dest || dest.disabled) throw new Error("BOT_DISABLED");
                    await load(dest, threadId);
                  })
                }
              />
            ) : tab === "folders" ? (
              <BotFolders bot={bot} rpc={rpc} busy={busy} perform={perform} onChange={updateBot} />
            ) : tab === "memory" ? (
              <div className="mx-auto w-full max-w-xl space-y-5 overflow-auto p-6">
                <form
                  className="space-y-3 text-sm"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const memory = String(new FormData(event.currentTarget).get("memory") ?? "");
                    void perform(async () => {
                      updateBot(await rpc.bots.remember({ ...scope, memory }));
                      setTab("chat");
                    });
                  }}
                >
                  <h2 className="text-lg font-semibold">{t("bot.memory")}</h2>
                  <label className="space-y-2">
                    <span>{t("bot.remember")}</span>
                    <textarea
                      rows={3}
                      name="memory"
                      className={field}
                      maxLength={4000}
                      defaultValue={bot.memory}
                    />
                  </label>
                  <Button type="submit" disabled={busy}>
                    {t("bot.save")}
                  </Button>
                </form>
                <BotMemoriesPanel key={bot.id} rpc={rpc} bot={bot} busy={busy} perform={perform} />
              </div>
            ) : tab === "browser" ? (
              <BotBrowser
                key={bot.id}
                userId={userId}
                botId={bot.id}
                initialUrl={browserUrl}
                onExcerpt={
                  !draft && !attachments.length && !proposal
                    ? (text) => {
                        setDraft(t("preview.fromBrowser") + "\n" + text);
                        setProjectIds([]);
                        setSearch("");
                        setSmart(false);
                        setTab("chat");
                      }
                    : undefined
                }
              />
            ) : tab === "assistant" ? (
              <BotAssistantPane
                key={bot.id}
                bot={bot}
                rpc={rpc}
                focus={destination?.botId === bot.id ? assistantEvent : undefined}
                run={onRun}
                open={(id) => void perform(() => load(bot, id, {}))}
                job={(id) => {
                  setGoalId(id);
                  setTab("jobs");
                }}
                draft={
                  !busy && !draft && !follow.text && !attachments.length && !proposal
                    ? (value, threadId, projectId) =>
                        void perform(() => load(bot, threadId, { draft: value, projectId }))
                    : undefined
                }
              />
            ) : tab === "plans" ? (
              <BotPlansPane
                key={bot.id}
                {...reportActions}
                bot={bot}
                projectId={included.length === 1 ? included[0]?.id : undefined}
              />
            ) : (
              <>
                {last && (
                  <PendingMemories
                    key={last.id}
                    rpc={rpc}
                    bot={bot}
                    thread={last.threadId}
                    disabled={busy}
                    open={() => setTab("memory")}
                  />
                )}
                <BotSuggestions
                  key={bot.id}
                  rpc={rpc}
                  bot={bot}
                  open={(id) => {
                    setGoalId(id);
                    setTab("jobs");
                  }}
                  onRun={onRun}
                />
                <MessageList key={thread ?? bot.id} className="min-h-0 flex-1 px-5 py-4">
                  {more && thread && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void perform(() => older(bot))}
                    >
                      {t("bot.older")}
                    </Button>
                  )}
                  {!turns.length && !pending && (
                    <div className="mx-auto my-10 max-w-md text-center">
                      <h2 className="text-xl font-semibold">{bot.name}</h2>
                      <p className="mt-3 text-sm text-muted-foreground">
                        {t(bot.folders.length ? "bot.empty" : "bot.emptyChat")}
                      </p>
                      {!bot.folders.length && (
                        <Button
                          className="mt-4"
                          size="sm"
                          variant="secondary"
                          onClick={() => setTab("folders")}
                        >
                          {t("bot.bind")}
                        </Button>
                      )}
                    </div>
                  )}
                  <BotHistory
                    rpc={rpc}
                    userId={userId}
                    runs={runs}
                    approvals={approvals}
                    toolCardsByRun={toolCardsByRun}
                    onRun={onRun}
                    onSteer={onSteer}
                    onCancelRun={onCancelRun}
                    onRefresh={onRefresh}
                    onRespond={onRespond}
                    bot={bot}
                    bots={bots}
                    models={models}
                    turns={turns}
                    busy={busy}
                    hasKey={!!profile?.hasApiKey}
                    confirming={!!proposal}
                    canReask={!draft && !attachments.length && !search && !smart}
                    onAdopt={
                      !draft && !attachments.length && !proposal
                        ? (answer) => {
                            setDraft(answer.slice(0, 8000));
                            composer.current?.focus();
                          }
                        : undefined
                    }
                    onLink={(url) => {
                      setBrowserUrl(url);
                      setTab("browser");
                    }}
                    onOpen={(dest, id) =>
                      void perform(async () => {
                        await load(dest, id);
                        setProjectIds([]);
                      })
                    }

                    onReask={(turn, revision) => {
                      setSelection(revision);
                      setDraft(turn.question);
                      setProjectIds(turn.projectIds ?? []);
                      setSearch(turn.search ?? "");
                      setSmart(!!turn.smartSearch);
                      setError(undefined);
                      composer.current?.focus();
                    }}
                    onPropose={setProposal}
                  />
                  {pending && (
                    <div className="mx-auto max-w-3xl space-y-3 text-sm">
                      <p className="ml-auto max-h-36 w-fit max-w-[85%] overflow-auto rounded-xl bg-muted px-4 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {draft}
                      </p>
                      <WaitingForReply
                        key={pending.requestId}
                        target={pending.target ?? t("studio.route")}
                        partial={partial}
                      />
                    </div>
                  )}
                  {thread && (
                    <JobUpdates
                      key={JSON.stringify([bot.id, thread])}
                      bot={bot}
                      threadId={thread}
                      rpc={rpc}
                      busy={busy}
                      open={(id) => {
                        setGoalId(id);
                        setTab("jobs");
                      }}
                    />
                  )}
                  <BotReports
                    key={draftKey}
                    hasDraft={!!(draft || attachments.length || search || smart)}
                    {...reportActions}
                    bot={bot}
                  />
                </MessageList>
                <div className="mx-auto max-h-[66%] w-full max-w-3xl space-y-2 overflow-auto p-4 pt-2">
                  {proposal ? (
                    <BotTaskConfirmation
                      bot={bot}
                      proposal={proposal}
                      setProposal={setProposal}
                      profile={profile}
                      rpc={rpc}
                      busy={busy}
                      onRun={onRun}
                      perform={perform}
                      onStarted={(turnId, runId) => {
                        attachRun(turnId, runId);
                        onRefresh();
                      }}
                    />
                  ) : (
                    <>
                      {bot.folders.length > 0 && (
                        <>
                          <details className="text-xs">
                            <summary className="cursor-pointer py-1">
                              {t("bot.searchScope")} ·{" "}
                              {projectIds === undefined
                                ? t("bot.all")
                                : included.map((folder) => folder.name).join(", ") || t("bot.none")}
                            </summary>
                            <div className="max-h-36 space-y-2 overflow-auto py-2">
                              <div className="flex gap-2">
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={busy}
                                  onClick={() => setProjectIds(undefined)}
                                >
                                  {t("bot.all")}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => setProjectIds([])}
                                >
                                  {t("bot.none")}
                                </Button>
                              </div>
                              {bot.folders.map((folder) => (
                                <label key={folder.id} className="flex items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={included.some((item) => item.id === folder.id)}
                                    disabled={busy}
                                    onChange={(event) => {
                                      const ids = included.map((item) => item.id);
                                      setProjectIds(
                                        event.target.checked
                                          ? [...ids, folder.id]
                                          : ids.filter((id) => id !== folder.id),
                                      );
                                    }}
                                  />
                                  <span className="truncate">
                                    {folder.name} · {folder.rootPath}
                                  </span>
                                </label>
                              ))}
                            </div>
                          </details>
                          <input
                            className={field}
                            disabled={busy || !included.length}
                            maxLength={100}
                            aria-label={t("bot.search")}
                            placeholder={t("bot.search")}
                            value={included.length ? search : ""}
                            onChange={(e) => {
                              setSearch(e.target.value);
                              setSmart(false);
                            }}
                          />
                          <label className="flex items-center gap-2 text-xs">
                            <input
                              type="checkbox"
                              aria-label={t("library.smart")}
                              checked={smart && included.length > 0}
                              disabled={busy || !included.length || !!search.trim()}
                              onChange={(e) => setSmart(e.target.checked)}
                            />
                            {t("library.smart")}
                            <span className="text-muted-foreground">{t("library.smartText")}</span>
                          </label>
                        </>
                      )}
                      <div className="flex flex-wrap items-start gap-3">
                        <BotAttachments
                          items={attachments}
                          set={setAttachments}
                          busy={busy}
                          perform={perform}
                        />
                        <BotChatModel
                          smart
                          primary={bot.modelProfile}
                          models={models}
                          disabled={busy}
                          value={selection}
                          onChange={(v) => {
                            setSelection(v);
                            setError(undefined);
                            composer.current?.focus();
                          }}
                        />
                        <BotConsult
                          scope={scope}
                          question={draft}
                          projectIds={included.map((f) => f.id)}
                          rpc={rpc}
                          threadId={thread}
                          models={models}
                          primary={chat.model}
                          disabled={busy || !!attachments.length || !!search.trim() || smart}
                          onDraft={(text) => {
                            setDraft(text);
                            delivery.discard(bot.id, thread);
                            composer.current?.focus();
                          }}
                        />
                        {thread && !busy && (
                          <BotThreadSummary
                            key={JSON.stringify([
                              thread,
                              turns.at(-1)?.id,
                              included.map((p) => p.id),
                            ])}
                            bot={bot}
                            rpc={rpc}
                            projectIds={included.map((p) => p.id)}
                            threadId={thread}
                            onRun={onRun}
                            resume={(q) => {
                              setDraft((d) => (d ? d + " " + q : q).slice(0, 8000));
                              composer.current?.focus();
                            }}
                          />
                        )}
                      </div>
                      {retry && !pending && (
                        <div
                          className="space-y-1 rounded-lg border border-border p-3 text-xs"
                          role="status"
                        >
                          <strong>{t("preview.retrySend")}</strong>
                          <p>
                            {t("preview.retry", {
                              name:
                                selection === "auto"
                                  ? t("studio.routeHelp")
                                  : chat.model
                                    ? [chat.model.name, chat.model.modelId, chat.model.origin].join(
                                        " · ",
                                      )
                                    : "—",
                              files: attachments.length,
                              folders: included.length,
                            })}
                          </p>
                          <UsageLine key={retry} scope={scope} rpc={rpc} />
                          <Button size="sm" variant="ghost" onClick={() => setTab("usage")}>
                            {t("preview.budget")}
                          </Button>
                        </div>
                      )}
                      {(pending || follow.text) && (
                        <FollowUpEditor
                          value={follow}
                          key={pending?.requestId}
                          onChange={delivery.changeFollow}
                          pending={
                            pending && {
                              requestId: pending.requestId,
                              model: pending.stopping ? undefined : pending.target,
                              stop: () => delivery.stop(scope),
                            }
                          }
                        />
                      )}
                      {!busy && chat.model && draft.trim() && (
                        <ContextPreview
                          key={JSON.stringify([
                            thread,
                            draft,
                            search,
                            smart,
                            selection,
                            chat.model.modelRevision,
                            projectIds,
                            attachments.map((a) => a.name),
                          ])}
                          rpc={rpc}
                          question={compose()}
                          send={(digest) => void perform(() => ask(digest))}
                        />
                      )}
                      {!pending && (
                        <BotComposer
                          key={draftKey}
                          inputRef={composer}
                          disabled={busy}
                          error={error === "assistant.ops.stale" ? t(error) : undefined}
                          sendDisabled={!chat.model}
                          value={draft}
                          onValueChange={(value) => {
                            if (!value) {
                              delivery.discard(bot.id, thread);
                              setError(undefined);
                            }
                            setDraft(value);
                          }}
                          onSend={async () => (await perform(ask)) ?? false}
                          actions={
                            <>
                              <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                                {selection === "auto" ? t("studio.routeHelp") : t("bot.privacy")}
                                {chat.input.modelProfile &&
                                  chat.input.modelProfile !== bot.modelProfile &&
                                  " " + t("studio.taskModel", { name: bot.modelProfile })}
                              </span>
                              {!chat.model && !chat.stale && (
                                <Button size="sm" disabled={busy} onClick={onSettings}>
                                  {t("cockpit.addKey")}
                                </Button>
                              )}
                            </>
                          }
                        />
                      )}
                    </>
                  )}
                </div>
              </>
            )}
          </>
        ) : busy ? (
          <p role="status" className="m-auto text-sm">
            {t("bot.syncing")}
          </p>
        ) : null}
      </div>
    </div>
  );
}
