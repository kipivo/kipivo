import { actionErrorMessage, errorMessage, type MessageKey } from "@kipivo/i18n";
import { canTransition, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import { Badge, Button } from "@kipivo/ui";
import { useEffect, useState } from "react";
import { Panel, RunBadge, useAction, useMessages } from "./shared";

type Run = RpcOutput["runs"]["get"];
type RunEvent = RpcOutput["listEvents"][number];
const eventLabels: Partial<Record<string, MessageKey>> = {
  "executor.started": "event.executor.started",
  "executor.completed": "event.executor.completed",
  "check.started": "event.check.started",
  "check.completed": "event.check.completed",
};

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

function TimelineEvent({ event }: { event: RunEvent }) {
  const { t } = useMessages();
  const { payload } = event;
  const fields = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : null;
  const check = event.kind.startsWith("check.");
  const executor = event.kind.startsWith("executor.");
  const label = Object.hasOwn(eventLabels, event.kind) ? eventLabels[event.kind] : undefined;
  const detail = check
    ? fields?.name
    : executor
      ? (fields?.executor ?? fields?.summary)
      : typeof payload === "string"
        ? payload
        : undefined;
  const state = check ? fields?.status : undefined;
  return (
    <li className="relative min-w-0 border-l border-line py-2 pl-5 first:pt-0 last:pb-0">
      <span
        aria-hidden="true"
        className="absolute top-3.5 -left-[5px] size-2.5 rounded-full border-2 border-panel bg-primary first:top-1"
      />
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-mono text-xs text-muted-foreground">#{event.seq}</span>
        <span className="text-sm font-medium wrap-anywhere">{label ? t(label) : event.kind}</span>
        {state === "passed" || state === "failed" || state === "timeout" ? (
          <Badge tone={state === "passed" ? "positive" : "danger"}>{t(`check.${state}`)}</Badge>
        ) : null}
      </div>
      {typeof detail === "string" && (
        <p className="mt-1 text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground">
          {detail}
        </p>
      )}
      {!label && detail === undefined && payload !== null && (
        <pre className="mt-1 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-muted-foreground">
          {JSON.stringify(payload)}
        </pre>
      )}
    </li>
  );
}

export interface AgentTimelineProps {
  run?: Run | null;
  events?: readonly RunEvent[];
  onCancel?: (input: RpcInput["runs"]["cancel"]) => void | Promise<void>;
  onRetry?: (input: RpcInput["runs"]["retry"]) => void | Promise<void>;
}

export function AgentTimeline(props: AgentTimelineProps) {
  return <Timeline key={props.run?.id} {...props} />;
}

function Timeline({ run, events = [], onCancel, onRetry }: AgentTimelineProps) {
  const { t, i18n } = useMessages();
  const action = useAction();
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
      <div className="grid gap-4 p-4 sm:p-5">
        {run.feedback && (
          <div className="border-l-2 border-primary pl-3">
            <h3 className="text-xs font-semibold text-muted-foreground">
              {t("timeline.feedback")}
            </h3>
            <p className="mt-1 text-sm wrap-anywhere whitespace-pre-wrap">{run.feedback}</p>
          </div>
        )}
        {run.errorCode && (
          <p role="status" className="rounded-control bg-danger-soft p-3 text-sm text-danger">
            {errorMessage(i18n, run.errorCode)}
          </p>
        )}
        {events.length ? (
          <ol role="list" className="ml-1">
            {events.map((event) => (
              <TimelineEvent key={event.seq} event={event} />
            ))}
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">{t("timeline.waiting")}</p>
        )}
        {run.summary && !events.some((event) => event.kind === "executor.completed") && (
          <p className="text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground">
            {run.summary}
          </p>
        )}
        {action.error !== null && (
          <p role="alert" className="text-sm text-danger">
            {actionErrorMessage(i18n, action.error)}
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
