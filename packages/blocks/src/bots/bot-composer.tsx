import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import {
  availableExecutorProfiles,
  availableRunFlows,
  executorName,
  modelName,
  type RpcInput,
  type RpcOutput,
} from "@kipivo/protocol";
import { Button, Checkbox, Textarea, useToast } from "@kipivo/ui";
import { ArrowUp02Icon, Icon } from "@kipivo/ui/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { AccountProfileSelect } from "../account-profile";
import { FileAttachButton, FileSelectionList, useFileSelection } from "../attachments";
import { useConsole } from "../console";
import { SnippetChoices } from "../console/snippets";
import { RunFlowSelect, useRunFlowPreference } from "../run-flow";
import { useConsoleUi } from "../store/console-ui";
import { TurnRuntimePopover } from "./turn-runtime-fields";

const flowLabels = {
  run: m.runFlowRun,
  analyze_then_do: m.runFlowAnalyzeThenDo,
  wait_for_go: m.runFlowWaitForGo,
};

type Bot = RpcOutput["bots"]["get"];
type Message = RpcOutput["messages"]["list"][number];

export function BotComposer({
  bot,
  hidden,
  atEnd,
  inputRef,
  onOpenSettings,
  onJumpToLatest,
  onSent,
}: {
  bot: Bot;
  hidden: boolean;
  atEnd: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  onOpenSettings?: () => void;
  onJumpToLatest: () => void;
  onSent: (message: Message) => void;
}) {
  const { client } = useConsole();
  const { locale, t } = useLocale();
  const toast = useToast();
  const cache = useQueryClient();
  const draft = useConsoleUi((state) => state.botDrafts[bot.id] ?? "");
  const setBotDraft = useConsoleUi((state) => state.setBotDraft);
  const clearBotDraft = useConsoleUi((state) => state.clearBotDraft);
  const setDraft = (value: string) => setBotDraft(bot.id, value);
  const [profile, setProfile] = useState("");
  const [executor, setExecutor] = useState("");
  const [model, setModel] = useState("");
  const hasProject = Boolean(bot.defaultProjectId);
  const [dispatch, setDispatch] = useState(hasProject);
  const [prevHasProject, setPrevHasProject] = useState(hasProject);
  if (hasProject !== prevHasProject) {
    setPrevHasProject(hasProject);
    setDispatch(hasProject);
  }
  const composerId = useId();
  const fallbackComposer = useRef<HTMLTextAreaElement>(null);
  const composer = inputRef ?? fallbackComposer;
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

  useEffect(() => {
    function focusComposer(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.code !== "KeyM" ||
        document.querySelector(':modal, [role="dialog"][data-open][data-slot="sheet"]')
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
  }, [composer]);

  const attachments = useFileSelection({ files: client.files, workspaceId: bot.workspaceId });
  const send = useMutation({
    mutationFn: (input: Omit<RpcInput["messages"]["send"], "botId">) =>
      client.rpc.messages.send({ botId: bot.id, ...input }),
    onSuccess: ({ message }, input) => {
      const current = useConsoleUi.getState().botDrafts[bot.id] ?? "";
      if (current.trim() === input.content) clearBotDraft(bot.id);
      attachments.clear();
      setExecutor("");
      setProfile("");
      setModel("");
      onSent(message);
      void cache.invalidateQueries({ queryKey: keys.workspace(bot.workspaceId) });
    },
    onError: (error) =>
      toast({
        kind: "error",
        title: t(m.botSendFailed),
        description: actionErrorMessage(error, locale),
      }),
  });

  return (
    <div className={hidden ? "hidden" : "shrink-0 px-3 pt-1 pb-3 sm:px-6 sm:pb-5"}>
      <form
        {...(!send.isPending ? attachments.events : undefined)}
        className="@container relative mx-auto w-full max-w-2xl rounded-panel border border-border bg-card px-2.5 pt-2 pb-2 shadow-card focus-within:border-ring/60 sm:px-3"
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
        <div className="grid w-full gap-2">
          {!atEnd && (
            <Button
              variant="secondary"
              size="sm"
              className="absolute right-4 bottom-full mb-2"
              onClick={onJumpToLatest}
            >
              {t(m.botJumpToLatest)}
            </Button>
          )}
          <FileSelectionList selection={attachments} disabled={send.isPending} />
          <label htmlFor={composerId} className="sr-only">
            {t(m.botMessageTo, { name: bot.name })}
          </label>
          <Textarea
            id={composerId}
            ref={composer}
            aria-keyshortcuts="Alt+M Meta+Enter Control+Enter"
            aria-describedby={!bot.defaultProjectId ? cloudHintId : undefined}
            className="max-h-36 min-h-14 resize-none border-0 bg-card px-1.5 leading-relaxed focus-visible:outline-none"
            rows={2}
            maxLength={32_000}
            placeholder={t(m.botMessageToPlaceholder, { name: bot.name })}
            required
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <SnippetChoices value={draft} workspaceId={bot.workspaceId} choose={setDraft} />
          <div className="flex min-w-0 items-center justify-between gap-1">
            <div className="flex min-w-0 items-center gap-1">
              <FileAttachButton selection={attachments} disabled={send.isPending} />
              <span className="hidden truncate text-xs text-muted-foreground @md:inline">
                {t(m.botAttachmentHint)}
              </span>
            </div>
            <div className="flex min-w-0 items-center gap-1.5">
              {bot.defaultProjectId && (
                <label className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Checkbox
                    checked={dispatch}
                    aria-describedby={cloud ? cloudHintId : undefined}
                    onCheckedChange={setDispatch}
                  />
                  {t(cloud ? m.botAllowCloudRun : m.botStartRun)}
                </label>
              )}
              {bot.defaultProjectId && dispatch && (
                <TurnRuntimePopover
                  bot={bot}
                  executor={executor}
                  model={model}
                  disabled={send.isPending}
                  summary={[
                    !cloud && modes.length > 1 ? t(flowLabels[flow.value]) : undefined,
                    model.trim() || bot.defaultModel || runtime,
                    !cloud && profiles.includes(profile) ? profile : undefined,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  onExecutor={(value) => {
                    setExecutor(value);
                    setProfile("");
                  }}
                  onModel={setModel}
                >
                  {!cloud && (modes.length > 1 || profiles.length > 0) && (
                    <div className="grid gap-2.5 border-b border-border pb-3">
                      <RunFlowSelect modes={modes} {...flow} disabled={send.isPending} />
                      <AccountProfileSelect
                        profiles={profiles}
                        value={profile}
                        onChange={setProfile}
                        disabled={send.isPending}
                      />
                    </div>
                  )}
                </TurnRuntimePopover>
              )}
              <Button
                type="submit"
                size="sm"
                variant="primary"
                className="size-9 rounded-full px-0"
                aria-label={send.isPending ? t(m.botSending) : t(m.botSend)}
                title={send.isPending ? t(m.botSending) : t(m.botSend)}
                disabled={send.isPending || attachments.busy || !draft.trim()}
              >
                <Icon icon={ArrowUp02Icon} size={18} aria-hidden />
              </Button>
            </div>
          </div>
          {(cloud || !bot.defaultProjectId) && (
            <p
              id={cloudHintId}
              className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
            >
              <span>
                {t(
                  cloud
                    ? bot.defaultProjectId
                      ? m.botCloudRunHint
                      : m.botCloudNeedsProject
                    : m.botLocalNeedsProject,
                )}
              </span>
              {!cloud && !bot.defaultProjectId && onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="cursor-pointer font-medium text-foreground underline underline-offset-4 hover:text-primary"
                >
                  {t(m.botSettingsTitle)}
                </button>
              )}
            </p>
          )}
        </div>
      </form>
    </div>
  );
}
