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
import { Button, ButtonGroup, Checkbox, Textarea, useToast } from "@kipivo/ui";
import { Icon, SentIcon } from "@kipivo/ui/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { AccountProfileSelect } from "../account-profile";
import { FileAttachButton, FileSelectionList, useFileSelection } from "../attachments";
import { useConsole } from "../console";
import { SnippetChoices } from "../console/snippets";
import { RunFlowSelect, useRunFlowPreference } from "../run-flow";
import { useMessages } from "../shared";
import { useConsoleUi } from "../store/console-ui";
import { TurnRuntimePopover } from "./turn-runtime-fields";

type Bot = RpcOutput["bots"]["get"];
type Message = RpcOutput["messages"]["list"][number];

export function BotComposer({
  bot,
  hidden,
  atEnd,
  onJumpToLatest,
  onSent,
}: {
  bot: Bot;
  hidden: boolean;
  atEnd: boolean;
  onJumpToLatest: () => void;
  onSent: (message: Message) => void;
}) {
  const { client } = useConsole();
  const { locale, t } = useMessages();
  const toast = useToast();
  const cache = useQueryClient();
  const draft = useConsoleUi((state) => state.botDrafts[bot.id] ?? "");
  const setBotDraft = useConsoleUi((state) => state.setBotDraft);
  const clearBotDraft = useConsoleUi((state) => state.clearBotDraft);
  const setDraft = (value: string) => setBotDraft(bot.id, value);
  const [profile, setProfile] = useState("");
  const [executor, setExecutor] = useState("");
  const [model, setModel] = useState("");
  const [dispatch, setDispatch] = useState(Boolean(bot.defaultProjectId));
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
        title: t("bot.sendFailed"),
        description: actionErrorMessage(error, locale),
      }),
  });

  return (
    <div className={hidden ? "hidden" : "shrink-0 px-3 pb-3 sm:px-5"}>
      <form
        {...(!send.isPending ? attachments.events : undefined)}
        className="relative z-10 mx-auto w-full max-w-2xl rounded-panel border border-border bg-card px-3 pt-2 pb-3 focus-within:border-ring/50 sm:px-4"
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
              {t("bot.jumpToLatest")}
            </Button>
          )}
          <FileSelectionList selection={attachments} disabled={send.isPending} />
          <label htmlFor={composerId} className="sr-only">
            {t("bot.messageTo", { name: bot.name })}
          </label>
          <Textarea
            id={composerId}
            ref={composer}
            aria-keyshortcuts="Alt+M"
            aria-describedby={cloud && !bot.defaultProjectId ? cloudHintId : undefined}
            className="max-h-36 min-h-14 resize-none border-transparent bg-card px-1.5 leading-relaxed focus-visible:border-transparent focus-visible:outline-none"
            rows={2}
            maxLength={32_000}
            placeholder={t("bot.messageToPlaceholder", { name: bot.name })}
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
          <ButtonGroup className="flex w-full flex-wrap items-center gap-x-2 gap-y-2 border-t border-border bg-transparent px-0 pt-2 pb-0">
            <FileAttachButton selection={attachments} disabled={send.isPending} />
            {bot.defaultProjectId && dispatch && (
              <TurnRuntimePopover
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
            {bot.defaultProjectId && (
              <label className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 px-1 text-xs font-medium text-muted-foreground">
                <Checkbox
                  checked={dispatch}
                  aria-describedby={cloud ? cloudHintId : undefined}
                  onCheckedChange={setDispatch}
                />
                {t(cloud ? "bot.allowCloudRun" : "bot.startRun")}
              </label>
            )}
            {bot.defaultProjectId && dispatch && !cloud && (
              <>
                <RunFlowSelect modes={modes} {...flow} disabled={send.isPending} compact />
                <AccountProfileSelect
                  profiles={profiles}
                  value={profile}
                  onChange={setProfile}
                  disabled={send.isPending}
                />
              </>
            )}
            <Button
              type="submit"
              size="sm"
              variant="primary"
              className="ml-auto"
              disabled={send.isPending || attachments.busy || !draft.trim()}
            >
              {send.isPending ? t("bot.sending") : t("bot.send")}
              <Icon icon={SentIcon} size={16} aria-hidden />
            </Button>
          </ButtonGroup>
          {cloud && (
            <p id={cloudHintId} className="text-xs text-muted-foreground">
              {t(bot.defaultProjectId ? "bot.cloudRunHint" : "bot.cloudNeedsProject")}
            </p>
          )}
        </div>
      </form>
    </div>
  );
}
