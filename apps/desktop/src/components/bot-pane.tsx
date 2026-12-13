import { BotConsult, UsageLine } from "./bot-consult";
import { ReplyActions, SteerTask, type SendDirective } from "./bot-actions";
import { canSteerRun } from "../lib/task-target";
import { FollowUpEditor, StopReply } from "./bot-chat-controls";
import { queuedQuestion, type FollowUp } from "../lib/bot-follow-up";
import { BotReply, WaitingForReply } from "./bot-reply";
import { BotChatModel } from "./bot-chat-model";
import { chatTarget } from "../lib/bot-chat-model";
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
import { BotSource, askWithProgress } from "./bot-source";
import { botSelectionKey, forgetBotPreferences, saveChatDraft } from "../lib/bot-drafts";
import type { ToolCallCard } from "../lib/stream-store";
import type { BotDestination } from "./bot-quick-access";
import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import { BotBrowser, BotEditor, BotFolders, botField as field } from "./bot-settings";
import { BotPlansPane, BotReports } from "./bot-plans";
import { restoreFolderSelection, selectedFolders, taskFolder } from "../lib/bot-scope";
import { DesktopApproval } from "./desktop-approval";
import type {
  Approval,
  Bot,
  BotThread,
  BotQuestion,
  BotHistoryEntry,
  BotConfig,
  BotAttachment,
  Run,
} from "@kipivo/protocol/domain";
import { Button, Badge } from "@kipivo/ui/web";
import { useEffect, useMemo, useRef, useState } from "react";

type Props = {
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
  | "plans"
  | "automations"
  | "jobs"
  | "browser"
  | "memory"
  | "edit";
type Profiles = Awaited<ReturnType<CoreRpcClient["providers"]["list"]>>;

function readSelection(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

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
}: Props) {
  const t = useTranslations();
  const [bots, setBots] = useState<Bot[]>([]);
  const [bot, setBot] = useState<Bot>();
  const [threads, setThreads] = useState<BotThread[]>([]);
  const [thread, setThread] = useState<string>();
  const [turns, setTurns] = useState<BotHistoryEntry[]>([]);
  const [creating, setCreating] = useState(false);
  const [goalId, setGoalId] = useState<string>();
  const [tab, setTab] = useState<Tab>("chat");
  const [projectIds, setProjectIds] = useState<string[]>();
  const [browserUrl, setBrowserUrl] = useState("");
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState<{
    requestId: string;
    target?: string;
    stopping?: boolean;
  }>();
  const [follow, setFollow] = useState<FollowUp>({ text: "" });
  const followRef = useRef(follow);
  function updateFollow(next: FollowUp) {
    followRef.current = next;
    setFollow(next);
  }
  const [retry, setRetry] = useState<string>();
  const [partial, setPartial] = useState("");
  const [attachments, setAttachments] = useState<BotAttachment[]>([]);
  const [selection, setSelection] = useState("");
  const [smart, setSmart] = useState(false);
  const [proposal, setProposal] = useState<{ turnId: string; prompt: string; projectId: string }>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();
  const [more, setMore] = useState(false);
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
  const bottom = useRef<HTMLDivElement>(null);
  const lastQuestion = useRef<{ key: string; id: string } | null>(null);
  const workspaceId = bot?.workspaceId ?? "";
  const writable = bot ? selectedFolders(bot).filter((item) => item.access === "write") : [];
  const target = bot && proposal ? taskFolder(bot, proposal.projectId) : undefined;
  const included = bot ? selectedFolders(bot, projectIds) : [];
  const profile = profiles.find((p) => p.name === bot?.modelProfile);
  const models = profiles
    .filter((p) => p.hasApiKey)
    .map((p) => ({
      name: p.name,
      modelId: p.modelId,
      modelRevision: p.modelRevision,
      origin: p.baseUrl ? new URL(p.baseUrl).origin : p.provider,
    }));
  const chat = chatTarget(models, bot?.modelProfile ?? "", selection);
  const scope = { workspaceId, botId: bot?.id ?? "" };
  const last = turns.at(-1);
  const selectionKey = botSelectionKey(userId);
  const draftKey = `${selectionKey}.${bot?.id}.${thread ?? ""}`;
  useEffect(() => {
    if (!bot || bot.disabled) return;
    try {
      saveChatDraft(localStorage, draftKey, thread, draft, selection);
    } catch {
      /* Drafts are best-effort when WebView storage is disabled. */
    }
  }, [bot?.id, bot?.disabled, draftKey, thread, draft, selection]);
  const liveRuns = useMemo(
    () =>
      new Map(runs.filter((run) => run.workspaceId === workspaceId).map((run) => [run.id, run])),
    [runs, workspaceId],
  );
  const linked = useMemo(
    () =>
      new Set(
        creating || tab !== "chat" ? [] : turns.flatMap((turn) => (turn.runId ? [turn.runId] : [])),
      ),
    [turns, creating, tab],
  );
  const pendingApprovals = approvals.filter(
    (a) => a.workspaceId === workspaceId && linked.has(a.runId) && a.status === "pending",
  );

  useEffect(() => {
    onVisibleRuns(linked);
    return () => onVisibleRuns(new Set());
  }, [linked, onVisibleRuns]);

  useEffect(() => {
    if (!bot) return;
    try {
      localStorage.setItem(selectionKey, bot.id);
      if (bot.disabled) return;
      localStorage.setItem(`${selectionKey}.${bot.id}`, thread ?? "");
      const key = `${selectionKey}.${bot.id}.${thread ?? ""}.folders`;
      if (projectIds) localStorage.setItem(key, JSON.stringify(projectIds));
      else localStorage.removeItem(key);
    } catch {
      // Restoring the selection is optional when local storage is unavailable.
    }
  }, [selectionKey, bot?.id, thread, projectIds]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest" });
  }, [last?.id, last?.runId, proposal?.turnId, tab, partial, pending?.requestId]);

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (cause) {
      setError(t(botRequestError(cause) ?? "bot.error"));
    } finally {
      if (followRef.current.after) updateFollow({ text: followRef.current.text });
      setPending(undefined);
      setPartial("");
      setBusy(false);
    }
  }
  function switchTo(
    next: Bot | undefined,
    list: BotThread[],
    id: string | undefined,
    items: BotHistoryEntry[],
  ) {
    setRetry(undefined);
    setGoalId(undefined);
    setBrowserUrl("");
    setBot(next);
    updateFollow({ text: "" });
    setAttachments([]);
    setSelection(
      next && !next.disabled
        ? (readSelection(`${selectionKey}.${next.id}.${id ?? ""}.model`) ?? "")
        : "",
    );
    if (next && mounted.current) onActivate(next.workspaceId);
    setThreads(list);
    setThread(id);
    lastQuestion.current = null;
    setTurns(items);
    setMore(items.length === 12);
    setTab("chat");
    const folders = next && readSelection(`${selectionKey}.${next.id}.${id ?? ""}.folders`);
    setProjectIds(folders && next ? restoreFolderSelection(next, folders) : undefined);
    setDraft(
      next && !next.disabled
        ? (readSelection(`${selectionKey}.${next.id}.${id ?? ""}.draft`) ?? "")
        : "",
    );
    setSmart(false);
    setSearch("");
    setProposal(undefined);
    setCreating(!next);
  }
  async function load(next?: Bot, selected?: string) {
    if (next?.disabled) {
      switchTo(next, [], undefined, []);
      return;
    }
    const list = next
      ? await rpc.bots.threads({ workspaceId: next.workspaceId, botId: next.id })
      : [];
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
    switchTo(next, list, id, items);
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
    setProjectIds((prev) => prev && selectedFolders(saved, prev).map((folder) => folder.id));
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
      switchTo(next, [], undefined, []);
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
      switchTo(undefined, [], undefined, []);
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
    setTab("chat");
    setDraft(prompt);
    setProjectIds([projectId]);
    setSearch("");
    setProposal(undefined);
  }
  const reportActions = { rpc, threadId: thread, onThread: openThread, onTask: suggest, onRun };
  async function ask() {
    if (!bot || !chat.model || !draft.trim() || busy) return;
    setRetry(undefined);
    const folders = included.map((item) => item.id);
    const target = selection === "auto" ? undefined : chat.model.name + " · " + chat.model.modelId;
    let question: Omit<BotQuestion, "requestId"> = {
      ...scope,
      smartSearch: smart && !search.trim() && folders.length > 0,
      attachments: attachments.length ? attachments : undefined,
      ...chat.input,
      threadId: thread,
      question: draft.trim(),
      search: folders.length ? search.trim() || undefined : undefined,
      projectIds: folders,
    };
    focusOnOpen.current = true;
    while (mounted.current) {
      const key = JSON.stringify([
        question.botId,
        question.threadId,
        question.question,
        question.search,
        question.projectIds,
        !!question.smartSearch,
        question.modelRevision ?? selection,
        question.attachments,
      ]);
      if (lastQuestion.current?.key !== key)
        lastQuestion.current = { key, id: crypto.randomUUID() };
      const requestId = lastQuestion.current.id;
      setPending({ requestId, target });
      const turn = await askWithProgress(rpc, { ...question, requestId }, setPartial).catch(
        (error) => {
          if (
            error instanceof Error &&
            /^(BOT_MODEL_(BUSY|TIMEOUT|AUTH|QUOTA|FAILED|CHANGED)|BOT_BUDGET)$/.test(error.message)
          )
            setRetry(requestId);
          // Retrying a failed queued turn must use the same reviewed destination.
          if (question.modelRevision && !selection) setSelection(question.modelRevision);
          throw error;
        },
      );
      lastQuestion.current = null;
      if (!mounted.current) return;
      // The first turn moves to a new storage key. Subsequent turns are
      // already covered by the active thread's draft effect.
      if (!question.threadId) {
        try {
          saveChatDraft(localStorage, draftKey, thread, "", selection);
        } catch {
          /* optional */
        }
      }
      setSmart(false);
      setAttachments([]);
      setSearch("");
      setThread(turn.threadId);
      setTurns((prev) => [...prev, turn]);
      setThreads((prev) => {
        const entry: BotThread = prev.find((item) => item.threadId === turn.threadId) ?? {
          ...scope,
          threadId: turn.threadId,
          title: turn.question.slice(0, 60),
          updatedAt: turn.createdAt,
        };
        return [
          { ...entry, updatedAt: turn.createdAt },
          ...prev.filter((item) => item.threadId !== turn.threadId),
        ].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
      });
      const next = followRef.current;
      updateFollow({ text: "" });
      setDraft(next.text);
      const queued = target && queuedQuestion(next, requestId, chat.model, folders, turn.threadId);
      if (!queued) return;
      question = { ...scope, ...queued };
    }
  }
  async function execute() {
    if (!bot || !proposal || !target || !profile?.hasApiKey) return;
    const { runId } = await rpc.bots.execute({
      ...scope,
      ...proposal,
      modelProfile: bot.modelProfile,
      environment: bot.environment,
      confirm: true,
    });
    setTurns((prev) =>
      prev.map((item) => (item.id === proposal.turnId ? { ...item, runId } : item)),
    );
    setProposal(undefined);
    onRefresh();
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
            <Button size="sm" disabled={busy} onClick={() => switchTo(bot, threads, undefined, [])}>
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
                if (thread && !items.some((item) => item.threadId === thread))
                  switchTo(bot, items, undefined, []);
                else setThreads(items);
              }}
            />
          </>
        )}
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {error && (
          <p role="alert" className="px-5 pt-3 text-xs text-destructive">
            {error}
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
                    setTab(item);
                    setError(undefined);
                  }}
                >
                  {t(
                    item === "jobs" ? "library.jobs" : item === "mcp" ? "tools.mcp" : `bot.${item}`,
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
                <div className="min-h-0 flex-1 overflow-auto px-5 py-4" aria-live="polite">
                  {more && thread && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          const older = await rpc.bots.history({
                            ...scope,
                            threadId: thread,
                            before: turns[0]?.id,
                          });
                          setTurns([...older, ...turns]);
                          setMore(older.length === 12);
                        })
                      }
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
                  {turns.map((turn, index) => (
                    <div
                      key={turn.id}
                      className="mx-auto mb-5 max-w-3xl space-y-3 text-sm leading-6"
                    >
                      <div className="ml-auto w-fit max-w-[85%] rounded-xl bg-muted px-4 py-2 break-words whitespace-pre-wrap">
                        {turn.question}
                        {turn.attachmentDigest && (
                          <span className="block text-xs text-muted-foreground">
                            {t("studio.hadFile")}
                          </span>
                        )}
                      </div>
                      <BotReply botName={bot.name} turn={turn} previous={turns[index - 1]} />
                      {(turn.search || turn.smartSearch || turn.references.length > 0) && (
                        <div className="space-y-1 text-xs text-muted-foreground">
                          {!turn.references.length && t("bot.noHits")}
                          {turn.references.map((ref, index) => (
                            <BotSource
                              key={index}
                              turnId={turn.id}
                              index={index}
                              refInfo={ref}
                              rpc={rpc}
                              scope={scope}
                            />
                          ))}
                        </div>
                      )}
                      <ReplyActions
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
                        rpc={rpc}
                        userId={userId}
                        botId={bot.id}
                        bots={bots}
                        models={models}
                        text={turn.answer}
                        summary={
                          turn.runId
                            ? (liveRuns.get(turn.runId)?.summary ?? turn.run?.summary)
                            : undefined
                        }
                        busy={busy}
                        onOpen={(dest, id) =>
                          void perform(async () => {
                            await load(dest, id);
                            setProjectIds([]);
                          })
                        }
                      />
                      {turn.id === last?.id &&
                        !!turn.answeredBy &&
                        !turn.attachmentDigest &&
                        !proposal &&
                        !turn.initiatedBy &&
                        models.some((m) => m.name !== turn.answeredBy) &&
                        turn.projectIds?.every((id) => bot.folders.some((f) => f.id === id)) && (
                          <select
                            className="mr-2 max-w-56 truncate rounded-md border border-border bg-background px-2 py-1 text-xs text-muted-foreground"
                            aria-label={t("studio.askAnother")}
                            title={t("studio.askAnotherHelp")}
                            value=""
                            disabled={busy || !!draft || !!attachments.length || !!search || smart}
                            onChange={(e) => {
                              if (!e.target.value) return;
                              setSelection(e.target.value);
                              setDraft(turn.question);
                              setProjectIds(turn.projectIds ?? []);
                              setSearch(turn.search ?? "");
                              setSmart(!!turn.smartSearch);
                              setError(undefined);
                              composer.current?.focus();
                            }}
                          >
                            <option value="" disabled>
                              {t("studio.askAnother")}
                            </option>
                            {models
                              .filter((m) => m.name !== turn.answeredBy)
                              .map((m) => (
                                <option key={m.modelRevision} value={m.modelRevision}>
                                  {m.name} · {m.modelId} · {m.origin}
                                </option>
                              ))}
                          </select>
                        )}
                      {turn.runId ? (
                        <BotRunCard
                          rpc={rpc}
                          runId={turn.runId}
                          cards={toolCardsByRun[turn.runId] ?? []}
                          bot={bot}
                          snapshot={turn.run}
                          live={liveRuns.get(turn.runId)}
                          approvals={pendingApprovals.filter((a) => a.runId === turn.runId)}
                          onRun={onRun}
                          onSteer={onSteer}
                          onCancelRun={onCancelRun}
                          onRespond={onRespond}
                        />
                      ) : (
                        writable.length > 0 && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={busy || !profile?.hasApiKey}
                            onClick={() =>
                              setProposal({ turnId: turn.id, prompt: turn.question, projectId: "" })
                            }
                          >
                            {t("bot.convert")}
                          </Button>
                        )
                      )}
                    </div>
                  ))}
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
                  <BotReports key={bot.id} {...reportActions} bot={bot} />
                  <div ref={bottom} />
                </div>
                <div className="mx-auto max-h-[66%] w-full max-w-3xl space-y-2 overflow-auto p-4 pt-2">
                  {proposal ? (
                    <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
                      <strong>{t("bot.confirm")}</strong>
                      <label>
                        <span className="sr-only">{t("bot.target")}</span>
                        <select
                          required
                          className={field}
                          disabled={busy}
                          value={target?.id ?? ""}
                          onChange={(event) =>
                            setProposal({ ...proposal, projectId: event.target.value })
                          }
                        >
                          <option disabled value="">
                            {t("bot.target")}
                          </option>
                          {writable.map((folder) => (
                            <option key={folder.id} value={folder.id}>
                              {folder.name} · {folder.rootPath}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p className="break-all">
                        {target?.rootPath} · {bot.modelProfile} · {t(`bot.${bot.environment}`)}
                      </p>
                      {target?.kind === "directory" && (
                        <p role="alert" className="text-destructive">
                          {t("bot.directoryWarning")}
                        </p>
                      )}
                      {bot.environment === "remote" && (
                        <p role="alert" className="text-destructive">
                          {t("bot.remoteWarning")}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">{t("bot.scope")}</p>
                      <textarea
                        className={field}
                        rows={3}
                        maxLength={8000}
                        value={proposal.prompt}
                        onChange={(e) => setProposal({ ...proposal, prompt: e.target.value })}
                      />
                      <div className="flex gap-2">
                        <Button
                          disabled={
                            busy || !target || !profile?.hasApiKey || !proposal.prompt.trim()
                          }
                          onClick={() => void perform(execute)}
                        >
                          {t("bot.execute")}
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={busy}
                          onClick={() => setProposal(undefined)}
                        >
                          {t("common.cancel")}
                        </Button>
                      </div>
                    </div>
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
                            setRetry(undefined);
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
                          onChange={updateFollow}
                          requestId={pending?.requestId}
                          model={pending?.stopping ? undefined : pending?.target}
                        />
                      )}
                      <textarea
                        hidden={!!pending}
                        ref={composer}
                        rows={2}
                        maxLength={8000}
                        disabled={busy}
                        className={field}
                        value={draft}
                        placeholder={t("bot.prompt")}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            if (chat.model) void perform(ask);
                          }
                        }}
                      />
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs text-muted-foreground">
                          {selection === "auto" ? t("studio.routeHelp") : t("bot.privacy")}
                          {chat.input.modelProfile &&
                            " " + t("studio.taskModel", { name: bot.modelProfile })}
                        </span>
                        {pending ? (
                          <StopReply
                            key={pending.requestId}
                            stop={() => {
                              setPending({ ...pending, stopping: true });
                              updateFollow({ text: followRef.current.text });
                              return rpc.bots.stop({ ...scope, requestId: pending.requestId });
                            }}
                          />
                        ) : !chat.model && !chat.stale ? (
                          <Button size="sm" className="shrink-0" onClick={onSettings}>
                            {t("cockpit.addKey")}
                          </Button>
                        ) : (
                          <Button
                            disabled={busy || !chat.model || !draft.trim()}
                            className="shrink-0"
                            onClick={() => void perform(ask)}
                          >
                            {t(busy ? "bot.wait" : retry ? "preview.retrySend" : "bot.send")}
                          </Button>
                        )}
                      </div>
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

function BotRunCard({
  rpc,
  cards,
  runId,
  bot,
  snapshot,
  live,
  approvals,
  onRun,
  onSteer,
  onCancelRun,
  onRespond,
}: Pick<Props, "rpc" | "approvals" | "onRun" | "onSteer" | "onCancelRun" | "onRespond"> & {
  runId: string;
  cards: ToolCallCard[];
  bot: Bot;
  snapshot: BotHistoryEntry["run"];
  live: Run | undefined;
}) {
  const t = useTranslations();
  const [cancelling, setCancelling] = useState(false);
  const run = live && (!snapshot || live.version >= snapshot.version) ? live : snapshot;
  const label =
    run?.environment === "container" || run?.environment === "remote"
      ? t(`bot.${run.environment}`)
      : t("bot.task");
  const active =
    run && ["queued", "dispatching", "running", "awaiting_approval"].includes(run.status);
  const tone =
    run?.status === "succeeded" || run?.status === "merged"
      ? "success"
      : run && ["failed", "interrupted", "awaiting_approval"].includes(run.status)
        ? "warning"
        : active
          ? "info"
          : "neutral";
  return (
    <section
      className="space-y-2 rounded-lg border border-border bg-muted/20 px-3 py-2"
      aria-label={label}
    >
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-xs">{label}</strong>
        <Badge tone={tone} dot live={run?.status === "running"}>
          {run ? t(`status.${run.status}`) : t("bot.syncing")}
        </Badge>
        <span className="text-xs">
          {bot.folders.find((folder) => folder.id === run?.projectId)?.name}
        </span>
        <span className="font-mono text-xs text-muted-foreground" title={runId}>
          {runId.slice(0, 12)}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {active && run && (
            <Button
              size="sm"
              variant="ghost"
              disabled={cancelling}
              onClick={async () => {
                setCancelling(true);
                try {
                  await onCancelRun(run);
                } finally {
                  setCancelling(false);
                }
              }}
            >
              {t("bot.cancelRun")}
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => onRun(runId)}>
            {t("bot.openRun")}
          </Button>
        </div>
      </div>
      {live && run === live && canSteerRun(live) && (
        <SteerTask key={live.executionId ?? live.id} run={live} send={onSteer} />
      )}
      {cards.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer">
            {t("library.tools")} ({cards.length})
          </summary>
          <ul className="mt-2 space-y-1">
            {cards.map((card) => (
              <li key={card.id} className="flex justify-between gap-2">
                <span className="truncate">{card.toolName}</span>
                <span>{t(`status.${card.status}`)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {run?.summary && <div className="whitespace-pre-wrap break-words">{run.summary}</div>}
      {run?.lastCheck && (
        <p className="text-xs text-muted-foreground">
          {t("bot.checks", { status: t(`status.${run.lastCheck.status}`) })}
        </p>
      )}
      {approvals.map((a) => (
        <DesktopApproval
          key={a.id}
          rpc={rpc}
          approval={a}
          allowAlways={false}
          onRespond={onRespond}
        />
      ))}
    </section>
  );
}

function PendingMemories({
  bot,
  thread,
  rpc,
  disabled,
  open,
}: {
  bot: Bot;
  thread: string;
  rpc: CoreRpcClient;
  disabled: boolean;
  open: () => void;
}) {
  const t = useTranslations();
  const [count, setCount] = useState(0);
  useEffect(() => {
    let live = true;
    void rpc.botLibrary
      .memories({ workspaceId: bot.workspaceId, botId: bot.id, source: "chat" })
      .then(
        (result) => {
          if (live) setCount(result.suggestions.filter((s) => s.threadId === thread).length);
        },
        () => {
          if (live) setCount(0);
        },
      );
    return () => {
      live = false;
    };
  }, [rpc, bot.id, bot.workspaceId, thread]);
  return count ? (
    <button
      type="button"
      className="self-start mx-5 mt-2 text-xs font-medium text-primary hover:underline"
      disabled={disabled}
      onClick={open}
    >
      {t("assist.memoryReview", { count })} →
    </button>
  ) : null;
}
