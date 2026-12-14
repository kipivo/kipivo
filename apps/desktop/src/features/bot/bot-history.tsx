import { replySamples } from "../../lib/bot-timings";
import { botSelectionKey } from "../../lib/bot-drafts";
import { useMemo } from "react";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button, MessageBubble, ModelPicker } from "@kipivo/ui/web";
import type { Bot, BotHistoryEntry } from "@kipivo/protocol/domain";
import { selectedFolders } from "../../lib/bot-scope";
import { modelLabel, type ChatModel } from "../../lib/bot-chat-model";
import { BotSource } from "./bot-source";
import { BotRunCard } from "./bot-run-card";
import { BotReply } from "./bot-reply";
import { ReplyActions } from "./bot-actions";
import type { TaskProposal } from "../../lib/bot-types";
import type { BotPaneProps } from "./use-bot-pane";

type Props = Pick<
  BotPaneProps,
  | "rpc"
  | "userId"
  | "runs"
  | "approvals"
  | "stream"
  | "onRun"
  | "onSteer"
  | "onCancelRun"
  | "onRefresh"
  | "onRespond"
> & {
  bot: Bot;
  bots: Bot[];
  models: ChatModel[];
  turns: BotHistoryEntry[];
  busy: boolean;
  hasKey: boolean;
  confirming: boolean;
  canReask: boolean;
  onAdopt?: (text: string) => void;
  onLink: (url: string) => void;
  onOpen: (dest: Bot, id: string) => void;
  onReask: (turn: BotHistoryEntry, revision: string) => void;
  onPropose: (task: TaskProposal) => void;
};
export function BotHistory({
  rpc,
  userId,
  runs,
  approvals,
  stream,
  onRun,
  onSteer,
  onCancelRun,
  onRefresh,
  onRespond,
  bot,
  bots,
  models,
  turns,
  busy,
  hasKey,
  confirming,
  canReask,
  onAdopt,
  onLink,
  onOpen,
  onReask,
  onPropose,
}: Props) {
  const t = useTranslations();
  const workspaceId = bot.workspaceId;
  const scope = { workspaceId, botId: bot.id };
  const writable = selectedFolders(bot).some((item) => item.access === "write");
  const pendingApprovals = approvals.filter(
    (a) => a.workspaceId === workspaceId && a.status === "pending",
  );
  const last = turns.at(-1);
  const samples = useMemo(() => {
    if (!turns.length) return new Map<string, never>();
    return new Map(replySamples(botSelectionKey(userId), bot.id).map((s) => [s.requestId, s]));
  }, [turns, userId, bot.id]);
  const liveRuns = useMemo(
    () =>
      new Map(runs.filter((run) => run.workspaceId === workspaceId).map((run) => [run.id, run])),
    [runs, workspaceId],
  );

  return turns.map((turn, index) => (
    <div key={turn.id} className="mx-auto w-full max-w-3xl space-y-3 text-sm leading-6">
      {turn.initiatedBy === "automation" ? (
        <p className="text-xs text-muted-foreground">
          {t("tools.scheduledReply")} · {turn.question}
        </p>
      ) : (
        <MessageBubble role="user">
          <span dir="auto">{turn.question}</span>
          {turn.attachmentDigest && (
            <span className="block text-xs text-muted-foreground">{t("studio.hadFile")}</span>
          )}
        </MessageBubble>
      )}
      <BotReply
        sample={samples.get(turn.requestId)}
        botName={bot.name}
        turn={turn}
        previous={turns[index - 1]}
      />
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
        onAdopt={onAdopt}
        onLink={onLink}
        rpc={rpc}
        userId={userId}
        botId={bot.id}
        bots={bots}
        models={models}
        text={turn.answer}
        summary={turn.runId ? (liveRuns.get(turn.runId)?.summary ?? turn.run?.summary) : undefined}
        busy={busy}

        onOpen={onOpen}
      />
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {turn.id === last?.id &&
          !!turn.answeredBy &&
          !turn.attachmentDigest &&
          !confirming &&
          !turn.initiatedBy &&
          models.some((m) => m.name !== turn.answeredBy) &&
          turn.projectIds?.every((id) => bot.folders.some((f) => f.id === id)) && (
            <div title={t("studio.askAnotherHelp")}>
              <ModelPicker
                className="w-48"
                size="sm"
                aria-label={t("studio.askAnother")}
                placeholder={t("studio.askAnother")}
                value={null}
                disabled={busy || !canReask}
                options={models
                  .filter((m) => m.name !== turn.answeredBy)
                  .map((m) => ({
                    value: m.modelRevision,
                    label: modelLabel(m),
                    description: m.origin,
                  }))}

                onChange={(revision) => onReask(turn, revision)}
              />
            </div>
          )}
        {!turn.runId && writable && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || !hasKey}
            onClick={() => onPropose({ turnId: turn.id, prompt: turn.question, projectId: "" })}
          >
            {t("bot.convert")}
          </Button>
        )}
      </div>
      {turn.runId && (
        <BotRunCard
          rpc={rpc}
          runId={turn.runId}
          stream={stream}
          bot={bot}
          snapshot={turn.run}
          live={liveRuns.get(turn.runId)}
          approvals={pendingApprovals.filter((a) => a.runId === turn.runId)}
          onRun={onRun}
          onSteer={onSteer}
          onCancelRun={onCancelRun}
          onRefresh={onRefresh}
          onRespond={onRespond}
        />
      )}
    </div>
  ));
}
