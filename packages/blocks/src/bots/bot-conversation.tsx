import { SnippetChoices } from "../console/snippets";
import { FocusedMemory, focusId } from "../console/search-focus";
import { BotMarkdown } from "./markdown";
import { AttachmentList, FilePicker, useFileSelection } from "../attachments";
import { keys } from "@kipivo/client/react";
import { describeCheckpointRestore } from "@kipivo/i18n";
import { actionErrorMessage, botLimitMessage } from "@kipivo/i18n/errors";
import {
  availableExecutorProfiles,
  availableRunFlows,
  executorName,
  modelName,
  type RpcInput,
  type RpcOutput,
} from "@kipivo/protocol";
import { Button, Notice, Textarea, useToast } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApprovalCard } from "./bot-approval-card";
import { RunCard, RunInspector, inspectorLayout, type RunSelection } from "./bot-run";
import { AccountProfileSelect } from "../account-profile";
import { RunFlowSelect, useRunFlowPreference } from "../run-flow";
import { TurnRuntimeFields } from "./turn-runtime-fields";
import { SubagentResult } from "./subagent-result";
import { BotSettings } from "./bot-settings";
import { useMessages } from "../shared";
import { useConsole } from "../console";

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
  const [noEarlier, setNoEarlier] = useState(false);
  const [draft, setDraft] = useState("");
  const [profile, setProfile] = useState("");
  const [executor, setExecutor] = useState("");
  const [model, setModel] = useState("");
  const [dispatch, setDispatch] = useState(Boolean(bot.defaultProjectId));
  const [run, setRun] = useState<RunSelection>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [atEnd, setAtEnd] = useState(true);
  const pinned = useRef(true);
  const scroller = useRef<HTMLDivElement>(null);
  const earlierHeight = useRef<number>(null);
  const composerId = useId();
  const composer = useRef<HTMLTextAreaElement>(null);
  const cloudHintId = `${composerId}-cloud-hint`;
  const cloud = bot.runtimeMode === "cloud_pi";
  const linked = useQuery({
    ...client.queries.bindings(bot.workspaceId, bot.defaultProjectId ?? bot.id),
    enabled: !!bot.defaultProjectId && !cloud,
  });
  const runners = useQuery({
    ...client.queries.runners(bot.workspaceId),
    enabled: !!bot.defaultProjectId && !cloud,
  });
  const bound = new Set(linked.data?.map(({ runnerId }) => runnerId));
  const capabilities = (runners.data ?? [])
    .filter(
      (runner) =>
        runner.online &&
        bound.has(runner.id) &&
        (bot.sandboxComputerId ? runner.kind === "sandbox" : runner.kind === "local") &&
        (!bot.preferredRunnerId || runner.id === bot.preferredRunnerId),
    )
    .map((runner) => runner.capabilities);
  const runtime = executor.trim() || bot.defaultExecutor;
  const profiles = availableExecutorProfiles(capabilities, runtime);
  const modes = availableRunFlows(capabilities, runtime);
  const flow = useRunFlowPreference(modes);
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

  useEffect(() => {
    function focusComposer(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.code !== "KeyM" ||
        document.querySelector(":modal")
      )
        return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("input, textarea, select, [contenteditable]")
      )
        return;
      if (!composer.current) return;
      event.preventDefault();
      composer.current.focus();
    }
    window.addEventListener("keydown", focusComposer);
    return () => window.removeEventListener("keydown", focusComposer);
  }, []);

  useEffect(() => {
    if (latest.data) setHistory((current) => mergeMessages(current, latest.data));
  }, [latest.data]);

  useLayoutEffect(() => {
    const area = scroller.current;
    if (!area || settingsOpen) return;
    if (earlierHeight.current !== null) {
      area.scrollTop += area.scrollHeight - earlierHeight.current;
      earlierHeight.current = null;
    } else if (pinned.current) {
      area.scrollTop = area.scrollHeight;
    }
  }, [first?.id, lastId, run, settingsOpen]);
  useLayoutEffect(() => {
    if (!targetMessage || focusedMessages.current === targetMessage) return;
    const node = document.getElementById("message-" + targetMessage);
    if (node) {
      focusedMessages.current = targetMessage;
      pinned.current = false;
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
  const attachments = useFileSelection({ files: client.files, workspaceId: bot.workspaceId });
  const send = useMutation({
    mutationFn: (input: Omit<RpcInput["messages"]["send"], "botId">) =>
      client.rpc.messages.send({ botId: bot.id, ...input }),
    onSuccess: ({ message }, input) => {
      setDraft((current) => (current.trim() === input.content ? "" : current));
      attachments.clear();
      setExecutor("");
      setProfile("");
      setModel("");
      pinned.current = true;
      setAtEnd(true);
      setHistory((current) => mergeMessages(current, [message]));
      void cache.invalidateQueries({ queryKey: keys.workspace(bot.workspaceId) });
    },
    onError: (error) =>
      toast({
        kind: "error",
        title: t("bot.sendFailed"),
        description: actionErrorMessage(error, locale),
      }),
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
        className="flex h-[min(49rem,calc(100dvh-12rem))] min-h-96 min-w-0 flex-col overflow-hidden rounded-panel border border-line bg-panel shadow-card"
        aria-labelledby={titleId}
      >
        <header className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
          <div className="min-w-0 flex-1 basis-32">
            <h1 id={titleId} className="text-xl font-semibold tracking-tight wrap-anywhere">
              {bot.name}
            </h1>
            <p className="mt-0.5 text-sm wrap-anywhere text-muted-foreground">{bot.rolePrompt}</p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={settingsOpen}
            aria-controls={settingsId}
            className="aria-expanded:bg-accent-soft aria-expanded:text-primary"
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
            const nearEnd = element.scrollHeight - element.scrollTop - element.clientHeight <= 32;
            pinned.current = nearEnd;
            setAtEnd(nearEnd);
          }}
        >
          <div className="mx-auto max-w-2xl">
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
                  <p role="alert" className="text-sm text-danger">
                    {t("bot.loadOlderFailed")}
                  </p>
                )}
              </div>
            )}
            <div
              role="log"
              aria-label={t("bot.messages")}
              aria-relevant="additions"
              aria-live={older.isPending ? "off" : "polite"}
            >
              <ol role="list" className="grid gap-5">
                {messages.map((message) => {
                  const author =
                    message.role === "user"
                      ? t("bot.you")
                      : message.role === "assistant"
                        ? bot.name
                        : t("bot.system");
                  const approval = message.approvalId
                    ? approvalsById.get(message.approvalId)
                    : undefined;
                  const active = message.runId ? activeRuns.get(message.runId) : undefined;
                  return (
                    <li
                      id={"message-" + message.id}
                      tabIndex={targetMessage === message.id ? -1 : undefined}
                      key={message.id}
                      className="grid min-w-0 gap-1.5"
                    >
                      <div
                        className={`flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground ${message.role === "user" ? "justify-end" : ""}`}
                      >
                        <span className="font-semibold wrap-anywhere">{author}</span>
                        <time
                          dateTime={message.createdAt}
                          title={new Date(message.createdAt).toLocaleString(locale || undefined)}
                          className="tabular-nums"
                        >
                          {new Date(message.createdAt).toLocaleTimeString(locale || undefined, {
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </time>
                      </div>
                      {(message.executor || message.model) && (
                        <p
                          className={`text-xs wrap-anywhere text-muted-foreground ${message.role === "user" ? "justify-self-end" : ""}`}
                        >
                          {[message.executor, message.model].filter(Boolean).join(" · ")}
                        </p>
                      )}
                      {message.kind === "subagent_result" ? (
                        <SubagentResult
                          content={message.content}
                          openRun={
                            message.runId
                              ? (title, trigger) => openRun(message.runId!, trigger, title)
                              : undefined
                          }
                        />
                      ) : message.kind === "run_card" && message.runId ? (
                        <RunCard
                          workspaceId={bot.workspaceId}
                          run={{
                            id: message.runId,
                            botId: bot.id,
                            title: active?.title ?? (message.content || t("bot.backgroundRun")),
                          }}
                          liveStatus={active?.status}
                          onOpen={setRun}
                        />
                      ) : message.kind === "approval_card" && approval ? (
                        <ApprovalCard approval={approval} onOpenRun={openRun} />
                      ) : message.kind === "checkpoint_restore" ? (
                        <p className="w-fit max-w-full rounded-control bg-raised px-3 py-2 text-sm wrap-anywhere">
                          {describeCheckpointRestore(message.content, locale)}
                        </p>
                      ) : message.kind === "external_question" ? (
                        <div className="w-fit max-w-full rounded-control bg-raised px-3 py-2 text-sm wrap-anywhere">
                          <p className="font-medium">
                            {t(
                              message.role === "assistant"
                                ? "channels.externalReply"
                                : "channels.externalQuestion",
                            )}
                          </p>
                          <p className="whitespace-pre-wrap">{message.content}</p>
                        </div>
                      ) : message.role !== "user" && !message.failureCode && message.content ? (
                        <div className="min-w-0 max-w-full text-sm leading-relaxed wrap-anywhere">
                          <BotMarkdown content={message.content} />
                        </div>
                      ) : (
                        <p
                          className={`max-w-full rounded-control px-3 py-2 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap ${message.role === "user" ? "w-fit justify-self-end rounded-2xl bg-accent-soft" : "w-fit px-0"}`}
                        >
                          {message.failureCode
                            ? botLimitMessage(message.failureCode, locale)
                            : message.content ||
                              (message.kind === "approval_card" ? t("approval.unavailable") : "")}
                        </p>
                      )}
                      <AttachmentList client={client.files} ids={message.fileIds} />
                      {message.role === "user" &&
                        (message.cloudTurnStatus === "queued" ||
                          message.cloudTurnStatus === "running") && (
                          <Button
                            size="sm"
                            className="justify-self-end"
                            disabled={stop.isPending}
                            onClick={() => stop.mutate(message.id)}
                          >
                            {t("bot.stopTurn")}
                          </Button>
                        )}
                    </li>
                  );
                })}
              </ol>
            </div>
          </div>
        </div>
        <form
          {...(!send.isPending ? attachments.events : undefined)}
          className={
            settingsOpen
              ? "hidden"
              : "relative z-10 mx-3 mb-3 shrink-0 rounded-panel border border-line bg-panel p-3 shadow-float sm:mx-5"
          }
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim() && !send.isPending && !attachments.busy)
              send.mutate({
                content: draft.trim(),
                dispatch: !!bot.defaultProjectId && dispatch,
                ...(bot.defaultProjectId &&
                  dispatch && {
                    executor: executorName.safeParse(executor).data,
                    model: modelName.safeParse(model).data,
                    profile: !cloud && profiles.includes(profile) ? profile : undefined,
                    ...(!cloud && flow.value !== "run" && { flowMode: flow.value }),
                  }),
                fileIds: attachments.files.map((file) => file.id),
              });
          }}
        >
          <div className="mx-auto grid max-w-2xl gap-2">
            {!atEnd && (
              <Button
                variant="secondary"
                size="sm"
                className="absolute right-4 bottom-full mb-2"
                onClick={() => {
                  pinned.current = true;
                  setAtEnd(true);
                  if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
                }}
              >
                {t("bot.jumpToLatest")}
              </Button>
            )}
            <label htmlFor={composerId} className="sr-only">
              {t("bot.messageTo", { name: bot.name })}
            </label>
            <Textarea
              id={composerId}
              ref={composer}
              aria-keyshortcuts="Alt+M"
              aria-describedby={cloud && !bot.defaultProjectId ? cloudHintId : undefined}
              className="max-h-36 min-h-16 border-transparent bg-raised"
              rows={2}
              maxLength={32_000}
              placeholder={t("bot.messageToPlaceholder", { name: bot.name })}
              required
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <SnippetChoices value={draft} workspaceId={bot.workspaceId} choose={setDraft} />
            <FilePicker selection={attachments} disabled={send.isPending} />
            {bot.defaultProjectId && dispatch && (
              <TurnRuntimeFields
                bot={bot}
                executor={executor}
                model={model}
                disabled={send.isPending}
                onExecutor={(value) => {
                  setExecutor(value);
                  setProfile("");
                }}
                onModel={setModel}
              />
            )}
            {bot.defaultProjectId && dispatch && !cloud && (
              <div className="flex flex-wrap gap-2">
                <RunFlowSelect modes={modes} {...flow} disabled={send.isPending} />
                <AccountProfileSelect
                  profiles={profiles}
                  value={profile}
                  onChange={setProfile}
                  disabled={send.isPending}
                />
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {bot.defaultProjectId && (
                <label className="inline-flex min-h-8 items-center gap-2 text-sm text-muted-foreground">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={dispatch}
                    aria-describedby={cloud ? cloudHintId : undefined}
                    onChange={(event) => setDispatch(event.target.checked)}
                  />
                  {t(cloud ? "bot.allowCloudRun" : "bot.startRun")}
                </label>
              )}
              <Button
                type="submit"
                size="sm"
                variant="primary"
                className="ml-auto"
                disabled={send.isPending || attachments.busy || !draft.trim()}
              >
                {send.isPending ? t("bot.sending") : t("bot.send")}
              </Button>
            </div>
            {cloud && (
              <p id={cloudHintId} className="text-xs text-muted-foreground">
                {t(bot.defaultProjectId ? "bot.cloudRunHint" : "bot.cloudNeedsProject")}
              </p>
            )}
          </div>
        </form>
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
