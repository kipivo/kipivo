import * as m from "@kipivo/i18n/messages";
import type { KipivoClient } from "@kipivo/client/react";
import { useLocale, runTimelineCopy } from "@kipivo/i18n";
import { actionErrorMessage, errorMessage } from "@kipivo/i18n/errors";
import { canTransition, isTerminal, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { useMemo, useState } from "react";
import { BotMarkdown } from "../bots/markdown";
import { Panel, RunBadge, useAction } from "../shared";
import { RunElapsed } from "./run-elapsed";
import { RunTimings } from "./run-timings";
import { RawTerminal } from "./raw-terminal";
import { alreadyInAgentMessage, TimelineSteps } from "./timeline-steps";

type Run = RpcOutput["runs"]["get"];
type RunEvent = RpcOutput["listEvents"][number];
const noEvents: readonly RunEvent[] = [];

export interface AgentTimelineProps {
  run?: Run | null;
  events?: readonly RunEvent[];
  rawLog?: RpcOutput["runs"]["listArtifacts"][number];
  files?: KipivoClient["files"];
  collapseFinalMessage?: boolean;
  onCancel?: (input: RpcInput["runs"]["cancel"]) => void | Promise<void>;
  onRetry?: (input: RpcInput["runs"]["retry"]) => void | Promise<void>;
}

export function AgentTimeline(props: AgentTimelineProps) {
  return <Timeline key={props.run?.id} {...props} />;
}

function Timeline({
  run,
  events = noEvents,
  rawLog,
  files,
  collapseFinalMessage = false,
  onCancel,
  onRetry,
}: AgentTimelineProps) {
  const { locale, t } = useLocale();
  const action = useAction();
  const [raw, setRaw] = useState(false);
  const { entries, finalAgentMessage, hasCompletion } = useMemo(() => {
    const entries = runTimelineCopy(events, locale);
    let finalAgentMessage: string | undefined;
    let hasCompletion = false;
    for (const entry of entries) {
      if (entry.kind === "agent.message") finalAgentMessage = entry.output;
      if (entry.kind === "executor.completed" && entry.output?.trim()) hasCompletion = true;
    }
    return { entries, finalAgentMessage, hasCompletion };
  }, [events, locale]);
  if (!run)
    return (
      <Panel title={t(m.timelineTitle)}>
        <p className="p-5 text-sm text-muted-foreground">{t(m.timelineEmpty)}</p>
      </Panel>
    );
  const canCancel = canTransition(run.status, run.status === "queued" ? "cancelled" : "cancelling");
  // Retry creates a new run rather than transitioning the previous one.
  const canRetry = run.status === "failed" || run.status === "cancelled";
  return (
    <Panel
      title={t(m.timelineTitle)}
      aside={
        <div className="flex flex-wrap items-center gap-2">
          <span role="status">
            <RunBadge status={run.status} />
          </span>
          {run.startedAt && <RunElapsed start={run.startedAt} end={run.finishedAt} />}
        </div>
      }
    >
      <div className="grid min-w-0 grid-cols-1 gap-4 p-4 sm:p-5">
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {run.subagentLabel && (
            <div className="flex gap-1" aria-label={t(m.botSubagentResult)}>
              <dt className="sr-only">{t(m.botSubagentResult)}</dt>
              <dd>{run.subagentLabel}</dd>
            </div>
          )}
          <div className="flex gap-1">
            <dt className="font-semibold">{t(m.commandExecutor)}</dt>
            <dd className="wrap-anywhere">{run.executor}</dd>
          </div>
          {run.model && (
            <div className="flex gap-1">
              <dt className="font-semibold">{t(m.commandModel)}</dt>
              <dd className="wrap-anywhere">{run.model}</dd>
            </div>
          )}
        </dl>
        {run.feedback && (
          <div className="border-l-2 border-primary pl-3">
            <h3 className="text-xs font-semibold text-muted-foreground">{t(m.timelineFeedback)}</h3>
            <p className="mt-1 text-sm wrap-anywhere whitespace-pre-wrap">{run.feedback}</p>
          </div>
        )}
        {run.errorCode && (
          <p
            role="status"
            className="rounded-control bg-destructive/10 p-3 text-sm text-destructive"
          >
            {errorMessage(run.errorCode, locale)}
          </p>
        )}
        {run.timings && <RunTimings timings={run.timings} />}
        {rawLog && (
          <div role="group" aria-label={t(m.timelineTitle)} className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={raw ? "ghost" : "secondary"}
              aria-pressed={!raw}
              onClick={() => setRaw(false)}
            >
              {t(m.timelineSteps)}
            </Button>
            <Button
              size="sm"
              variant={raw ? "secondary" : "ghost"}
              aria-pressed={raw}
              onClick={() => setRaw(true)}
            >
              {t(m.timelineRawLog)}
            </Button>
          </div>
        )}
        {raw && rawLog ? (
          <RawTerminal artifact={rawLog} files={files} />
        ) : (
          <>
            {entries.length ? (
              <TimelineSteps
                entries={entries}
                finalAgentMessage={finalAgentMessage}
                collapseFinalMessage={collapseFinalMessage}
                headSha={run.headSha}
                active={!isTerminal(run.status) && run.status !== "awaiting_review"}
              />
            ) : (
              <p className="text-sm text-muted-foreground">{t(m.timelineWaiting)}</p>
            )}
            {run.summary &&
              !collapseFinalMessage &&
              !hasCompletion &&
              !alreadyInAgentMessage(run.summary, finalAgentMessage) && (
                <div className="min-w-0 text-sm wrap-anywhere text-muted-foreground">
                  <BotMarkdown content={run.summary} />
                </div>
              )}
          </>
        )}
        {action.error !== null && (
          <p role="alert" className="text-sm text-destructive">
            {actionErrorMessage(action.error, locale)}
          </p>
        )}
        {canCancel && onCancel && (
          <Button
            size="sm"
            className="justify-self-start"
            disabled={action.pending}
            onClick={() => void action.perform(() => onCancel({ runId: run.id }))}
          >
            {t(m.timelineCancel)}
          </Button>
        )}
        {canRetry && onRetry && (
          <Button
            size="sm"
            className="justify-self-start"
            disabled={action.pending}
            onClick={() => void action.perform(() => onRetry({ runId: run.id }))}
          >
            {t(m.timelineRetry)}
          </Button>
        )}
      </div>
    </Panel>
  );
}
