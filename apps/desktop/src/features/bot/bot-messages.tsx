import { useStore } from "zustand";
import { useTranslations } from "@kipivo/i18n/desktop";
import { BotHistory } from "./bot-history";
import { PendingMemories } from "./bot-run-card";
import { WaitingForReply } from "./bot-reply";
import { BotSuggestions } from "./bot-usage";
import { JobUpdates } from "./bot-job-board";

import { BotReports } from "./bot-plans";
import { Button, MessageList } from "@kipivo/ui/web";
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
  progress,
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
      {" "}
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
        {pending && (
          <div className="mx-auto max-w-3xl space-y-3 text-sm">
            <p className="ml-auto max-h-36 w-fit max-w-[85%] overflow-auto rounded-xl bg-muted px-4 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
              {draft}
            </p>
            <ReplyProgress
              key={pending.requestId}
              target={pending.target ?? t("studio.route")}
              progress={progress}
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
    </>
  );
}

function ReplyProgress({
  progress,
  target,
}: Pick<NonNullable<BotPaneState["conversation"]>, "progress"> & { target: string }) {
  const partial = useStore(progress, (s) => s.partial);
  return <WaitingForReply target={target} partial={partial} />;
}
