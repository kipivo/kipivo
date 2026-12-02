import * as m from "@kipivo/i18n/messages";
import { type RunTimelineEntry, useLocale } from "@kipivo/i18n";
import { Badge } from "@kipivo/ui";
import { ToolCallCard, type ToolCallStatus } from "@kipivo/ui/components/agent";
import { File01Icon, Icon } from "@kipivo/ui/icons";
import { useState, type ComponentPropsWithRef } from "react";
import { BotMarkdown } from "../bots/markdown";

const checkLabels = {
  passed: m.checkPassed,
  failed: m.checkFailed,
  timeout: m.checkTimeout,
};

const marker = {
  agent: "bg-primary",
  thought: "bg-muted-foreground",
  tool: "bg-info",
  file: "bg-success",
  check: "bg-warning",
  system: "bg-muted-foreground",
};

export type TimelineRowProps = Pick<
  ComponentPropsWithRef<"li">,
  "ref" | "aria-posinset" | "aria-setsize"
> & { "data-index"?: number };

export const timelineRowClass =
  "relative min-w-0 border-l border-border py-1.5 pl-4 first:pt-0 last:pb-0";

function resolveToolStatus(event: RunTimelineEntry): ToolCallStatus {
  if (
    event.check === "failed" ||
    event.check === "timeout" ||
    event.status === "failed" ||
    event.status === "error"
  )
    return "error";
  if (
    event.kind === "tool.started" ||
    event.kind === "check.started" ||
    event.status === "in_progress"
  )
    return "running";
  if (event.kind === "tool.completed" || event.check === "passed" || event.status === "completed")
    return "success";
  return "neutral";
}

export function TimelineEvent({
  event,
  hideOutput,
  collapseOutput = false,
  headSha,
  row,
  expansion,
}: {
  event: RunTimelineEntry;
  hideOutput?: boolean;
  collapseOutput?: boolean;
  headSha?: string | null;
  row?: TimelineRowProps;
  expansion?: Map<number, boolean>;
}) {
  const { t } = useLocale();
  const { label, detail, output, category, status, check } = event;
  const title = label ?? event.kind;
  const visibleOutput = output && !hideOutput ? output : undefined;
  const seqPrefix = (
    <span className="font-mono text-xs tabular-nums text-muted-foreground">#{event.seq}</span>
  );

  if (category === "tool" || category === "check") {
    const toolStatus = resolveToolStatus(event);
    const shortSingleLine =
      Boolean(visibleOutput) && visibleOutput!.length <= 240 && !visibleOutput!.includes("\n");
    const statusBadge = check ? (
      <Badge tone={check === "passed" ? "positive" : "danger"}>{t(checkLabels[check])}</Badge>
    ) : status && status !== "completed" && status !== "in_progress" ? (
      <Badge className="wrap-anywhere">{status}</Badge>
    ) : undefined;

    return (
      <li className={timelineRowClass} {...row}>
        <span
          aria-hidden="true"
          className={`absolute top-4 -left-[5px] size-2.5 rounded-full border-2 border-card ${marker[category]}`}
        />
        <ToolCallCard
          staticMotion
          status={toolStatus}
          prefix={seqPrefix}
          label={title}
          summary={detail}
          badge={statusBadge}
          defaultOpen={shortSingleLine}
          initialOpen={expansion?.get(event.seq)}
          onOpenChange={(open) => expansion?.set(event.seq, open)}
          openOnError
        >
          {visibleOutput && (
            <pre className="max-h-72 overflow-auto font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted-foreground">
              {visibleOutput}
            </pre>
          )}
        </ToolCallCard>
      </li>
    );
  }

  if (category === "file") {
    return (
      <li className={timelineRowClass} {...row}>
        <span
          aria-hidden="true"
          className={`absolute top-4 -left-[5px] size-2.5 rounded-full border-2 border-card ${marker.file}`}
        />
        <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-2 rounded-control border border-border bg-muted/40 px-3 py-1.5">
          <Icon icon={File01Icon} size={15} aria-hidden className="shrink-0 text-success" />
          {seqPrefix}
          <span className="text-sm font-medium">{title}</span>
          {detail && (
            <code className="min-w-0 flex-1 font-mono text-xs wrap-anywhere text-muted-foreground">
              {detail}
            </code>
          )}
          {status && <Badge className="wrap-anywhere">{status}</Badge>}
        </div>
      </li>
    );
  }

  const markdown = event.kind === "agent.message" || event.kind === "executor.completed";
  return (
    <li className={timelineRowClass} {...row}>
      <span
        aria-hidden="true"
        className={`absolute top-5 -left-[5px] size-2.5 rounded-full border-2 border-card ${marker[category]}`}
      />
      <div
        className={
          category === "thought"
            ? "min-w-0 rounded-control border border-dashed border-border bg-muted/35 px-3 py-2"
            : "min-w-0 rounded-control border border-border bg-muted/50 px-3 py-2"
        }
      >
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          {seqPrefix}
          <span className="text-sm font-medium wrap-anywhere">{title}</span>
          {headSha && (
            <code title={headSha} className="font-mono text-xs text-muted-foreground">
              {headSha.slice(0, 12)}
            </code>
          )}
          {status && <Badge className="wrap-anywhere">{status}</Badge>}
        </div>
        {detail && <p className="mt-1 text-sm wrap-anywhere whitespace-pre-wrap">{detail}</p>}
        {visibleOutput &&
          (markdown ? (
            collapseOutput ? (
              <CollapsedMarkdownOutput
                value={visibleOutput}
                seq={event.seq}
                expansion={expansion}
              />
            ) : (
              <div className="mt-1 min-w-0 text-sm wrap-anywhere">
                <BotMarkdown content={visibleOutput} />
              </div>
            )
          ) : (
            <EventOutput value={visibleOutput} seq={event.seq} expansion={expansion} />
          ))}
      </div>
    </li>
  );
}

function CollapsedMarkdownOutput({
  value,
  seq,
  expansion,
}: {
  value: string;
  seq: number;
  expansion?: Map<number, boolean>;
}) {
  const { t } = useLocale();
  const [initialOpen] = useState(() => expansion?.get(seq));
  const lines = value.split("\n", 5);
  if (value.length <= 280 && lines.length <= 4)
    return (
      <div className="mt-1 min-w-0 text-sm wrap-anywhere">
        <BotMarkdown content={value} />
      </div>
    );
  const excerpt = Array.from(lines[0] ?? "")
    .slice(0, 140)
    .join("")
    .trimEnd();
  return (
    <details
      className="group mt-1 min-w-0"
      open={initialOpen}
      onToggle={({ currentTarget, target }) => {
        if (currentTarget === target) expansion?.set(seq, currentTarget.open);
      }}
    >
      <summary className="cursor-pointer rounded-control py-1 text-xs font-semibold text-accent-foreground focus-visible:outline focus-visible:outline-primary">
        <span className="group-open:hidden">{t(m.timelineShowOutput)}</span>
        <span className="hidden group-open:inline">{t(m.timelineHideOutput)}</span>
        {excerpt && (
          <span className="ml-2 font-normal text-muted-foreground group-open:hidden">
            {excerpt}
            {value.length > excerpt.length ? "…" : ""}
          </span>
        )}
      </summary>
      <div className="mt-1.5 min-w-0 text-sm wrap-anywhere">
        <BotMarkdown content={value} />
      </div>
    </details>
  );
}

function EventOutput({
  value,
  seq,
  expansion,
}: {
  value: string;
  seq: number;
  expansion?: Map<number, boolean>;
}) {
  const { t } = useLocale();
  const [initialOpen] = useState(() => expansion?.get(seq));
  const className = "mt-1 text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground";
  const lines = value.split("\n", 7);
  if (value.length <= 420 && lines.length <= 6) return <p className={className}>{value}</p>;
  const excerpt = Array.from(lines.slice(0, 3).join("\n")).slice(0, 180).join("").trimEnd();
  return (
    <details
      className="group mt-1"
      open={initialOpen}
      onToggle={({ currentTarget, target }) => {
        if (currentTarget === target) expansion?.set(seq, currentTarget.open);
      }}
    >
      <summary className="cursor-pointer rounded-control py-1 text-xs font-semibold text-accent-foreground focus-visible:outline focus-visible:outline-primary">
        <span className="group-open:hidden">{t(m.timelineShowOutput)}</span>
        <span className="hidden group-open:inline">{t(m.timelineHideOutput)}</span>
        <span className={`${className} block font-normal group-open:hidden`}>{excerpt}…</span>
      </summary>
      <p className={className}>{value}</p>
    </details>
  );
}
