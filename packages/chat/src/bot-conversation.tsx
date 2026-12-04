import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import type { RpcOutput } from "@kipivo/protocol";
import { Button, Notice, Sheet, useToast } from "@kipivo/ui";
import { ThinkingLoader } from "@kipivo/ui/components/thinking-loader";
import { Icon, StopIcon } from "@kipivo/ui/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useConsole, useConsolePrefs, useConsoleUi } from "@kipivo/blocks";
import { FocusedMemory, focusId } from "@kipivo/blocks/chat-support";
import { BotActionsMenu } from "./bot-actions";
import { BotComposer } from "./bot-composer";
import { BotMessageList } from "./bot-message-list";
import { RunInspector, type RunSelection } from "./bot-run";
import { BotSettings } from "./bot-settings";
import { BotWelcome } from "./bot-welcome";
import { BotContextInspector } from "./bot-context-inspector";
import { BotConversationHeader, headerIconButton } from "./bot-conversation-header";
import { getLiveWork } from "./workbench-data";
import { useWorkbenchMedia } from "./workbench-media";

type Bot = RpcOutput["bots"]["get"];
type Message = RpcOutput["messages"]["list"][number];

function mergeMessages(previous: readonly Message[], page: readonly Message[]) {
  const unique = new Map(previous.map((message) => [message.id, message]));
  for (const message of page) unique.set(message.id, message);
  return [...unique.values()].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
}

export function BotConversation({ bot, focus }: { bot: Bot; focus?: string }) {
  const targetMessage = focusId(focus, "message");
  const targetMemory = focusId(focus, "memory");
  const { client } = useConsole();
  const { locale, t } = useLocale();
  const toast = useToast();
  const cache = useQueryClient();
  const latestOptions = client.queries.botMessages(bot.workspaceId, bot.id);
  const latest = useQuery(latestOptions);
  const target = useQuery({
    queryKey: [...latestOptions.queryKey, "anchor", targetMessage],
    queryFn: ({ signal }) =>
      client.rpc.messages.list({ botId: bot.id, anchor: targetMessage }, { signal }),
    enabled: !!targetMessage,
  });
  const approvals = useQuery(client.queries.botApprovals(bot.workspaceId, bot.id));
  const activity = useQuery(client.queries.botActivity(bot.workspaceId));
  const [history, setHistory] = useState<Message[]>([]);
  const [prevLatest, setPrevLatest] = useState<readonly Message[] | undefined>(latest.data);
  if (latest.data && latest.data !== prevLatest) {
    setPrevLatest(latest.data);
    setHistory((current) => mergeMessages(current, latest.data));
  }
  const projects = useQuery(client.queries.projects(bot.workspaceId));
  const project = projects.data?.find(({ id }) => id === bot.defaultProjectId)?.name;
  const wide = useWorkbenchMedia("context");
  const wideContextOpen = useConsolePrefs((state) => state.contextInspectorOpen);
  const setWideContextOpen = useConsolePrefs((state) => state.setContextInspectorOpen);
  const [narrowContextOpen, setNarrowContextOpen] = useState(false);
  const contextTrigger = useRef<HTMLButtonElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const contextId = useId();
  const [noEarlier, setNoEarlier] = useState(false);
  const [run, setRun] = useState<RunSelection>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!bot.snoozedUntil) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [bot.snoozedUntil]);
  const snoozed = !!bot.snoozedUntil && Date.parse(bot.snoozedUntil) > now;
  const showWideContext = !settingsOpen && wideContextOpen;
  const contextOpen = !settingsOpen && (wide ? wideContextOpen : narrowContextOpen);
  const setContextOpen = wide ? setWideContextOpen : setNarrowContextOpen;
  const [atEnd, setAtEnd] = useState(true);
  const pinned = useRef(true);
  const scroller = useRef<HTMLDivElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const setBotDraft = useConsoleUi((state) => state.setBotDraft);
  const followedScrollTop = useRef<number>(null);
  const threadContent = useRef<HTMLDivElement>(null);
  const earlierHeight = useRef<number>(null);
  const titleId = useId();
  const settingsId = useId();
  const messages = useMemo(
    () => mergeMessages(mergeMessages(history, target.data ?? []), latest.data ?? []),
    [history, latest.data, target.data],
  );
  const focusedMessages = useRef<string | null>(null);
  const first = messages.at(0);
  const lastId = messages.at(-1)?.id;
  const approvalsById = new Map(approvals.data?.map((approval) => [approval.id, approval]));
  const botRuns = activity.data?.runs.filter(({ botId }) => botId === bot.id) ?? [];
  const activeRuns = new Map(botRuns.map((item) => [item.id, item]));
  const live = getLiveWork(messages, botRuns);

  const scrollToLatest = useCallback(() => {
    const area = scroller.current;
    if (!area) return;
    area.scrollTop = area.scrollHeight;
    followedScrollTop.current = area.scrollTop;
  }, []);

  useLayoutEffect(() => {
    const area = scroller.current;
    if (!area || settingsOpen) return;
    if (earlierHeight.current !== null) {
      followedScrollTop.current = null;
      area.scrollTop += area.scrollHeight - earlierHeight.current;
      earlierHeight.current = null;
    } else if (pinned.current) {
      scrollToLatest();
    }
  }, [first?.id, lastId, scrollToLatest, settingsOpen]);

  useEffect(() => {
    const area = scroller.current;
    const content = threadContent.current;
    if (!area || !content || settingsOpen) return;

    const observer = new ResizeObserver(() => {
      if (pinned.current && earlierHeight.current === null) scrollToLatest();
    });
    observer.observe(area);
    observer.observe(content);
    return () => observer.disconnect();
  }, [scrollToLatest, settingsOpen]);

  useLayoutEffect(() => {
    if (!targetMessage || focusedMessages.current === targetMessage) return;
    const node = document.getElementById("message-" + targetMessage);
    if (node) {
      focusedMessages.current = targetMessage;
      pinned.current = false;
      followedScrollTop.current = null;
      node.scrollIntoView({ block: "nearest" });
      node.focus({ preventScroll: true });
    }
  }, [messages, targetMessage]);

  const older = useMutation({
    mutationFn: (before: string) =>
      cache.fetchQuery(client.queries.botMessages(bot.workspaceId, bot.id, before)),
    onSuccess: (page) => {
      if (!page.length) {
        setNoEarlier(true);
        return;
      }
      earlierHeight.current = scroller.current?.scrollHeight ?? null;
      setHistory((current) => mergeMessages(current, page));
    },
  });

  const stop = useMutation({
    mutationFn: async (target: NonNullable<typeof live.stop>) => {
      if (target.kind === "turn")
        await client.rpc.messages.stop({ botId: bot.id, messageId: target.id });
      else await client.rpc.runs.cancel({ runId: target.id });
    },
    onSuccess: () => void cache.invalidateQueries({ queryKey: keys.workspace(bot.workspaceId) }),
    onError: (error, target) =>
      toast({
        kind: "error",
        title: t(target.kind === "turn" ? m.botStopTurn : m.timelineCancel),
        description: actionErrorMessage(error, locale),
      }),
  });

  function openRun(id: string, trigger: HTMLButtonElement, title?: string) {
    setRun({
      id,
      botId: bot.id,
      title: title ?? activeRuns.get(id)?.title ?? t(m.botRunDetails),
      trigger,
    });
  }

  const runOpenedFromSheet = !wide && !!run?.trigger.closest('[data-slot="sheet"]');
  const runDetails = run && (
    <RunInspector
      key={run.id}
      workspaceId={bot.workspaceId}
      selection={run}
      workbench
      fallbackFocus={contextTrigger}
      onClose={() => setRun(undefined)}
    />
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <BotConversationHeader
        name={bot.name}
        project={project}
        titleId={titleId}
        settingsId={settingsId}
        settingsOpen={settingsOpen}
        settingsTrigger={settingsTrigger}
        onSettings={() => setSettingsOpen((open) => !open)}
        contextId={contextId}
        contextOpen={contextOpen}
        contextTrigger={contextTrigger}
        hasContextSheet={!wide}
        onContext={() => {
          if (settingsOpen) {
            setSettingsOpen(false);
            setContextOpen(true);
          } else {
            setContextOpen(!contextOpen);
          }
        }}
        actions={
          <BotActionsMenu
            bot={bot}
            workspaceId={bot.workspaceId}
            currentBotId={bot.id}
            snoozed={snoozed}
            iconSize={18}
            triggerClassName={headerIconButton}
          />
        }
      />
      <div
        className={`grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)] grid-cols-[minmax(0,1fr)] ${showWideContext ? "xl:grid-cols-[minmax(0,1fr)_19rem]" : ""}`}
      >
        <section
          className="flex min-h-0 min-w-0 flex-col overflow-hidden"
          aria-labelledby={titleId}
        >
          {targetMemory && (
            <div className="max-h-48 shrink-0 overflow-auto p-3">
              <FocusedMemory workspaceId={bot.workspaceId} botId={bot.id} memoryId={targetMemory} />
            </div>
          )}
          <div id={settingsId} className={settingsOpen ? "contents" : "hidden"}>
            {settingsOpen && <BotSettings bot={bot} />}
          </div>
          <div
            ref={scroller}
            className={
              settingsOpen
                ? "hidden"
                : "relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-4 pb-5 [overflow-anchor:none] sm:px-6"
            }
            onScroll={(event) => {
              const element = event.currentTarget;
              // Content can grow before the browser delivers the scroll event from following it.
              if (element.scrollTop === followedScrollTop.current) return;
              followedScrollTop.current = null;
              const nearEnd = element.scrollHeight - element.scrollTop - element.clientHeight <= 32;
              pinned.current = nearEnd;
              setAtEnd(nearEnd);
            }}
          >
            <div ref={threadContent} className="mx-auto min-w-0 max-w-2xl">
              {latest.isError && (
                <Notice retry={() => void latest.refetch()} retryLabel={t(m.commonTryAgain)}>
                  {t(m.botLoadMessagesFailed)}
                </Notice>
              )}
              {approvals.isError && (
                <Notice retry={() => void approvals.refetch()} retryLabel={t(m.commonTryAgain)}>
                  {t(m.approvalLoadFailed)}
                </Notice>
              )}
              {latest.isPending && (
                <div className="py-2">
                  <ThinkingLoader variant="pill" size="sm" label={t(m.botLoadingConversation)} />
                </div>
              )}
              {latest.isSuccess && !messages.length && (
                <BotWelcome
                  bot={bot}
                  project={project}
                  onPickPrompt={(text) => {
                    setBotDraft(bot.id, text);
                    requestAnimationFrame(() => {
                      const field = composerInput.current;
                      if (!field) return;
                      field.focus();
                      field.setSelectionRange(text.length, text.length);
                    });
                  }}
                />
              )}
              {first && !noEarlier && (
                <div className="mb-4 grid justify-items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={older.isPending}
                    onClick={() => older.mutate(first.id)}
                  >
                    {older.isPending ? t(m.botLoadingOlder) : t(m.botLoadOlder)}
                  </Button>
                  {older.isError && (
                    <p role="alert" className="text-sm text-destructive">
                      {t(m.botLoadOlderFailed)}
                    </p>
                  )}
                </div>
              )}
              <BotMessageList
                bot={bot}
                messages={messages}
                approvalsById={approvalsById}
                activeRuns={activeRuns}
                targetMessage={targetMessage}
                loadingOlder={older.isPending}
                onSelectRun={setRun}
                onOpenRun={openRun}
              />
            </div>
          </div>
          {!settingsOpen && live.count > 0 && (
            <div className="shrink-0 px-4 sm:px-6">
              <div className="mx-auto flex min-h-9 max-w-2xl items-center justify-between gap-2 border-t border-border/80 py-1 text-xs">
                <ThinkingLoader
                  variant="plain"
                  size="sm"
                  label={t(m.botLiveWork, { count: live.count })}
                />
                {live.stop && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="gap-1 px-2 text-xs"
                    aria-label={t(live.stop.kind === "turn" ? m.botStopTurn : m.timelineCancel)}
                    title={live.stop.kind === "run" ? live.stop.title : t(m.botStopTurn)}
                    disabled={stop.isPending}
                    onClick={() => live.stop && stop.mutate(live.stop)}
                  >
                    <Icon icon={StopIcon} size={13} aria-hidden />
                    {t(m.botStop)}
                  </Button>
                )}
              </div>
            </div>
          )}
          <BotComposer
            bot={bot}
            project={project}
            hidden={settingsOpen}
            atEnd={atEnd}
            inputRef={composerInput}
            onOpenSettings={() => {
              setSettingsOpen(true);
              requestAnimationFrame(() => {
                const firstControl = document
                  .getElementById(settingsId)
                  ?.querySelector<HTMLElement>(
                    'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
                  );
                (firstControl ?? settingsTrigger.current)?.focus();
              });
            }}
            onJumpToLatest={() => {
              pinned.current = true;
              setAtEnd(true);
              scrollToLatest();
            }}
            onSent={(message) => {
              pinned.current = true;
              setAtEnd(true);
              setHistory((current) => mergeMessages(current, [message]));
            }}
          />
        </section>
        {showWideContext && (
          <aside
            id={wide ? contextId : undefined}
            aria-label={t(m.botContext)}
            className="my-3 me-3 hidden min-h-0 min-w-0 flex-col self-start overflow-hidden rounded-panel border border-border bg-card shadow-card max-h-[calc(100%-1.5rem)] xl:flex"
          >
            <BotContextInspector
              bot={bot}
              project={project}
              active={botRuns}
              onClose={() => {
                setWideContextOpen(false);
                contextTrigger.current?.focus();
              }}
              onOpenRun={openRun}
            />
          </aside>
        )}
      </div>
      {!wide && (
        <Sheet
          id={contextId}
          title={t(m.botContext)}
          open={!settingsOpen && narrowContextOpen}
          onOpenChange={(open, details) => {
            // Escape belongs to the native evidence dialog while it is over this sheet.
            if (!open && runOpenedFromSheet) details.cancel();
            else setNarrowContextOpen(open);
          }}
          side="right"
          className="flex flex-col overflow-hidden border-s border-border bg-card"
          finalFocus={contextTrigger}
        >
          {!settingsOpen && narrowContextOpen && (
            <BotContextInspector
              bot={bot}
              project={project}
              active={botRuns}
              onClose={() => setNarrowContextOpen(false)}
              onOpenRun={openRun}
            />
          )}
          {runOpenedFromSheet && runDetails}
        </Sheet>
      )}
      {!runOpenedFromSheet && runDetails}
    </div>
  );
}
