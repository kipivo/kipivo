import { useStore } from "zustand";
import { useTranslations } from "@kipivo/i18n/desktop";
import { ToolActivity } from "./bot-extensions";
import { BotChatReminders } from "./bot-chat-reminders";
import { BotHistory } from "./bot-history";
import { PendingMemories } from "./bot-run-card";
import { WaitingForReply } from "./bot-reply";
import { BotSuggestions } from "./bot-usage";
import { JobUpdates } from "./bot-job-board";

import { BotReports } from "./bot-plans";
import { Avatar, Button, MessageBubble, MessageList } from "@kipivo/ui/web";
import type { BotPaneState } from "./use-bot-pane";

export function BotMessages({
  pane,
  controls: { perform, busy, rpc, onRefresh },
  last,
  bot,
  onRun,
  thread,
  more,
  older,
  turns,
  pending,
  userId,
  runs,
  approvals,
  stream,
  onSteer,
  onCancelRun,
  onRespond,
  bots,
  models,
  profile,
  proposal,
  attachments,
  search,
  smart,
  composer,
  load,
  draftKey,
  reportActions,
}: NonNullable<BotPaneState["conversation"]>) {
  const {
    setTab,
    setGoalId,
    setDraft,
    setBrowserUrl,
    setProjectIds,
    setSelection,
    setSearch,
    setSmart,
    setError,
    setProposal,
  } = pane;

  const t = useTranslations();
  const draft = useStore(pane.store, (s) => (pending ? s.draft : !!s.draft));
  return (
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
      <MessageList key={thread ?? bot.id} follow={!pending} className="min-h-0 flex-1 px-5 py-4">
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
          <div className="mx-auto my-12 flex max-w-md flex-col items-center rounded-panel border border-border bg-card/70 px-6 py-8 text-center shadow-xs">
            {bot.avatar ? (
              <span
                aria-hidden="true"
                className="mb-3 grid size-11 place-items-center rounded-xl bg-muted text-xl"
              >
                {bot.avatar}
              </span>
            ) : (
              <Avatar
                aria-hidden="true"
                kind="agent"
                seed={bot.id}
                name={bot.name}
                size={40}
                className="mb-3"
              />
            )}
            <h2 className="text-lg font-semibold tracking-tight">{bot.name}</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {t(bot.folders.length ? "bot.empty" : "bot.emptyChat")}
            </p>
            {!bot.folders.length && (
              <Button
                className="mt-5"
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
          stream={stream}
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
        {thread && !pending && (
          <BotChatReminders
            key={JSON.stringify(["reminder", bot.id, thread])}
            botId={bot.id}
            workspaceId={bot.workspaceId}
            threadId={thread}
            lastId={last?.id}
            pane={pane}
            rpc={rpc}
            busy={busy}
          />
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
        {!pending && last && (
          <ToolActivity
            rpc={rpc}
            key={last.requestId}
            scope={{ workspaceId: bot.workspaceId, botId: bot.id }}
            requestId={last.requestId}
            live={false}
            retry={
              !busy && !draft && !attachments.length && !proposal && !last.initiatedBy
                ? () => setDraft(last.question)
                : undefined
            }
          />
        )}
        {pending && (
          <div className="mx-auto w-full min-w-0 max-w-3xl space-y-3 text-sm">
            <MessageBubble role="user" className="max-h-36 overflow-auto">
              <span dir="auto">{draft}</span>
            </MessageBubble>
            <ToolActivity
              rpc={rpc}
              key={pending.requestId}
              scope={pending}
              requestId={pending.requestId}
              live
            />
            <WaitingForReply
              key={pending.requestId}
              target={pending.target ?? t("studio.route")}
              rpc={rpc}
              request={pending}
            />
          </div>
        )}
      </MessageList>
    </>
  );
}
