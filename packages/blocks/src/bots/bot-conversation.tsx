import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import type { RpcOutput } from "@kipivo/protocol";
import { Button, Notice, useToast } from "@kipivo/ui";
import { Icon, SidebarLeft01Icon } from "@kipivo/ui/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useConsole } from "../console";
import { FocusedMemory, focusId } from "../console/search-focus";
import { useMessages } from "../shared";
import { BotComposer } from "./bot-composer";
import { BotMessageList } from "./bot-message-list";
import { RunInspector, inspectorLayout, type RunSelection } from "./bot-run";
import { BotSettings } from "./bot-settings";
import { useBotListControl } from "./bots";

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
  const { locale, t } = useMessages();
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
  const listControl = useBotListControl();
  const [noEarlier, setNoEarlier] = useState(false);
  const [run, setRun] = useState<RunSelection>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [atEnd, setAtEnd] = useState(true);
  const pinned = useRef(true);
  const scroller = useRef<HTMLDivElement>(null);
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
  const activeRuns = new Map(activity.data?.runs.map((item) => [item.id, item]));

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
  }, [first?.id, lastId, run, scrollToLatest, settingsOpen]);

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
    mutationFn: (messageId: string) => client.rpc.messages.stop({ botId: bot.id, messageId }),
    onSuccess: () => void cache.invalidateQueries({ queryKey: keys.workspace(bot.workspaceId) }),
    onError: (error) =>
      toast({
        kind: "error",
        title: t("bot.stopTurn"),
        description: actionErrorMessage(error, locale),
      }),
  });

  function openRun(id: string, trigger: HTMLButtonElement, title?: string) {
    setRun({
      id,
      botId: bot.id,
      title: title ?? activeRuns.get(id)?.title ?? t("bot.runDetails"),
      trigger,
    });
  }

  return (
    <div className={run && !settingsOpen ? inspectorLayout : "min-w-0"}>
      <section
        className="flex h-[min(49rem,calc(100dvh-12rem))] min-h-96 min-w-0 flex-col overflow-hidden rounded-panel border border-border bg-card shadow-card"
        aria-labelledby={titleId}
      >
        <header className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
          <div className="flex min-w-0 flex-1 basis-32 items-start gap-2.5">
            {listControl && (
              <Button
                variant="secondary"
                size="sm"
                type="button"
                className="mt-0.5 shrink-0 2xl:hidden"
                aria-expanded={listControl.open}
                aria-controls={listControl.sidebarId}
                onClick={listControl.toggle}
              >
                <Icon icon={SidebarLeft01Icon} size={15} aria-hidden />
                {t("bot.listToggle")}
              </Button>
            )}
            <div className="min-w-0 flex-1">
              <h1 id={titleId} className="text-xl font-semibold tracking-tight wrap-anywhere">
                {bot.name}
              </h1>
              <p className="mt-0.5 text-sm wrap-anywhere text-muted-foreground">{bot.rolePrompt}</p>
            </div>
          </div>
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={settingsOpen}
            aria-controls={settingsId}
            className="aria-expanded:bg-accent aria-expanded:text-primary"
            onClick={() => setSettingsOpen((open) => !open)}
          >
            {t("botSettings.title")}
          </Button>
        </header>
        {targetMemory && (
          <div className="max-h-48 overflow-auto p-3">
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
              : "min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 [overflow-anchor:none] sm:px-5"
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
          <div ref={threadContent} className="mx-auto max-w-2xl">
            {latest.isError && (
              <Notice retry={() => void latest.refetch()} retryLabel={t("common.tryAgain")}>
                {t("bot.loadMessagesFailed")}
              </Notice>
            )}
            {approvals.isError && (
              <Notice retry={() => void approvals.refetch()} retryLabel={t("common.tryAgain")}>
                {t("approval.loadFailed")}
              </Notice>
            )}
            {latest.isPending && (
              <p role="status" className="text-sm text-muted-foreground">
                {t("bot.loadingConversation")}
              </p>
            )}
            {latest.isSuccess && !messages.length && (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {t("bot.emptyMessages")}
              </p>
            )}
            {first && !noEarlier && (
              <div className="mb-4 grid justify-items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={older.isPending}
                  onClick={() => older.mutate(first.id)}
                >
                  {older.isPending ? t("bot.loadingOlder") : t("bot.loadOlder")}
                </Button>
                {older.isError && (
                  <p role="alert" className="text-sm text-destructive">
                    {t("bot.loadOlderFailed")}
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
              stopping={stop.isPending}
              onSelectRun={setRun}
              onOpenRun={openRun}
              onStopTurn={(messageId) => stop.mutate(messageId)}
            />
          </div>
        </div>
        <BotComposer
          bot={bot}
          hidden={settingsOpen}
          atEnd={atEnd}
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
      {run && !settingsOpen && (
        <RunInspector
          key={run.id}
          workspaceId={bot.workspaceId}
          selection={run}
          onClose={() => setRun(undefined)}
        />
      )}
    </div>
  );
}
