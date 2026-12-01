import type { KipivoClient } from "@kipivo/client/react";
import { runTimelineCopy } from "@kipivo/i18n";
import { actionErrorMessage, errorMessage } from "@kipivo/i18n/errors";
import { canTransition, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { useEffect, useMemo, useState } from "react";
import { BotMarkdown } from "../bots/markdown";
import { Panel, RunBadge, useAction, useMessages } from "../shared";
import { RunTimings } from "./run-timings";
import { RawTerminal } from "./raw-terminal";
import { TimelineEvent } from "./timeline-event";

type Run = RpcOutput["runs"]["get"];
type RunEvent = RpcOutput["listEvents"][number];
const noEvents: readonly RunEvent[] = [];

function alreadyInAgentMessage(output?: string, agentMessage?: string) {
  const normalize = (text?: string) => text?.normalize().replace(/\s+/gu, " ").trim() ?? "";
  const summary = normalize(output);
  return summary.length > 0 && normalize(agentMessage).includes(summary);
}

function Elapsed({ start, end }: { start: string; end: string | null }) {
  const { t } = useMessages();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (end) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [start, end]);
  const seconds = Math.max(
    0,
    Math.floor(((end ? Date.parse(end) : now) - Date.parse(start)) / 1000),
  );
  const elapsed = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60];
  return (
    <time
      aria-label={`${t("timeline.elapsed")} ${elapsed.join(":")}`}
      dateTime={`PT${seconds}S`}
      className="font-mono text-xs tabular-nums text-muted-foreground"
    >
      {elapsed.map((part) => String(part).padStart(2, "0")).join(":")}
    </time>
  );
}

export interface AgentTimelineProps {
  run?: Run | null;
  events?: readonly RunEvent[];
  rawLog?: RpcOutput["runs"]["listArtifacts"][number];
  files?: KipivoClient["files"];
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
  onCancel,
  onRetry,
}: AgentTimelineProps) {
  const { t, locale } = useMessages();
  const action = useAction();
  const [raw, setRaw] = useState(false);
  const { entries, finalAgentMessage, hasCompletion } = useMemo(() => {
    const entries = runTimelineCopy(events);
    let finalAgentMessage: string | undefined;
    let hasCompletion = false;
    for (const entry of entries) {
      if (entry.kind === "agent.message") finalAgentMessage = entry.output;
      if (entry.kind === "executor.completed" && entry.output?.trim()) hasCompletion = true;
    }
    return { entries, finalAgentMessage, hasCompletion };
  }, [events]);
  if (!run)
    return (
      <Panel title={t("timeline.title")}>
        <p className="p-5 text-sm text-muted-foreground">{t("timeline.empty")}</p>
      </Panel>
    );
  const canCancel = canTransition(run.status, run.status === "queued" ? "cancelled" : "cancelling");
  // Retry creates a new run rather than transitioning the previous one.
  const canRetry = run.status === "failed" || run.status === "cancelled";
  return (
    <Panel
      title={t("timeline.title")}
      aside={
        <div className="flex flex-wrap items-center gap-2">
          <span role="status">
            <RunBadge status={run.status} />
          </span>
          {run.startedAt && <Elapsed start={run.startedAt} end={run.finishedAt} />}
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-4 p-4 sm:p-5">
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {run.subagentLabel && (
            <div className="flex gap-1" aria-label={t("bot.subagentResult")}>
              <dt className="sr-only">{t("bot.subagentResult")}</dt>
              <dd>{run.subagentLabel}</dd>
            </div>
          )}
          <div className="flex gap-1">
            <dt className="font-semibold">{t("command.executor")}</dt>
            <dd className="wrap-anywhere">{run.executor}</dd>
          </div>
          {run.model && (
            <div className="flex gap-1">
              <dt className="font-semibold">{t("command.model")}</dt>
              <dd className="wrap-anywhere">{run.model}</dd>
            </div>
          )}
        </dl>
        {run.feedback && (
          <div className="border-l-2 border-primary pl-3">
            <h3 className="text-xs font-semibold text-muted-foreground">
              {t("timeline.feedback")}
            </h3>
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
          <div role="group" aria-label={t("timeline.title")} className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={raw ? "ghost" : "secondary"}
              aria-pressed={!raw}
              onClick={() => setRaw(false)}
            >
              {t("timeline.steps")}
            </Button>
            <Button
              size="sm"
              variant={raw ? "secondary" : "ghost"}
              aria-pressed={raw}
              onClick={() => setRaw(true)}
            >
              {t("timeline.rawLog")}
            </Button>
          </div>
        )}
        {raw && rawLog ? (
          <RawTerminal artifact={rawLog} files={files} />
        ) : (
          <>
            {entries.length ? (
              <ol role="list" className="ml-1">
                {entries.map((event) => (
                  <TimelineEvent
                    key={event.seq}
                    event={event}
                    hideOutput={
                      event.kind === "executor.completed" &&
                      alreadyInAgentMessage(event.output, finalAgentMessage)
                    }
                    headSha={event.kind === "executor.completed" ? run.headSha : undefined}
                  />
                ))}
              </ol>
            ) : (
              <p className="text-sm text-muted-foreground">{t("timeline.waiting")}</p>
            )}
            {run.summary &&
              !hasCompletion &&
              !alreadyInAgentMessage(run.summary, finalAgentMessage) && (
                <div className="text-sm wrap-anywhere text-muted-foreground">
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
            {t("timeline.cancel")}
          </Button>
        )}
        {canRetry && onRetry && (
          <Button
            size="sm"
            className="justify-self-start"
            disabled={action.pending}
            onClick={() => void action.perform(() => onRetry({ runId: run.id }))}
          >
            {t("timeline.retry")}
          </Button>
        )}
      </div>
    </Panel>
  );
}
