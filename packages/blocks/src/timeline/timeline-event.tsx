import type { RunTimelineEntry } from "@kipivo/i18n";
import { Badge } from "@kipivo/ui";
import { BotMarkdown } from "../bots/markdown";
import { useMessages } from "../shared";

const marker = {
  agent: "bg-primary",
  thought: "bg-muted-foreground",
  tool: "bg-primary",
  file: "bg-success",
  check: "bg-warning",
  system: "bg-muted-foreground",
};

export function TimelineEvent({
  event,
  hideOutput,
  headSha,
}: {
  event: RunTimelineEntry;
  hideOutput?: boolean;
  headSha?: string | null;
}) {
  const { t } = useMessages();
  const { label, detail, output, category, status, check } = event;
  const markdown = event.kind === "agent.message" || event.kind === "executor.completed";
  return (
    <li className="relative min-w-0 border-l border-border py-1.5 pl-4 first:pt-0 last:pb-0">
      <span
        aria-hidden="true"
        className={`absolute top-5 -left-[5px] size-2.5 rounded-full border-2 border-card ${marker[category]}`}
      />
      <div className="min-w-0 rounded-control border border-border bg-muted px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="font-mono text-xs tabular-nums text-muted-foreground">#{event.seq}</span>
          <span className="text-sm font-medium wrap-anywhere">{label ? t(label) : event.kind}</span>
          {headSha && (
            <code title={headSha} className="text-xs text-muted-foreground">
              {headSha.slice(0, 12)}
            </code>
          )}
          {check ? (
            <Badge tone={check === "passed" ? "positive" : "danger"}>{t(`check.${check}`)}</Badge>
          ) : (
            status && <Badge className="wrap-anywhere">{status}</Badge>
          )}
        </div>
        {detail && (
          <p
            className={`mt-1 text-sm wrap-anywhere whitespace-pre-wrap ${category === "file" ? "font-mono" : ""}`}
          >
            {detail}
          </p>
        )}
        {output &&
          !hideOutput &&
          (markdown ? (
            <div className="mt-1 text-sm wrap-anywhere">
              <BotMarkdown content={output} />
            </div>
          ) : (
            <EventOutput value={output} monospaced={category === "tool" || category === "check"} />
          ))}
      </div>
    </li>
  );
}

function EventOutput({ value, monospaced }: { value: string; monospaced: boolean }) {
  const { t } = useMessages();
  const className = `mt-1 text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground ${monospaced ? "font-mono" : ""}`;
  const lines = value.split("\n", 7);
  if (value.length <= 420 && lines.length <= 6) return <p className={className}>{value}</p>;
  const excerpt = Array.from(lines.slice(0, 3).join("\n")).slice(0, 180).join("").trimEnd();
  return (
    <details className="group mt-1">
      <summary className="cursor-pointer rounded-control py-1 text-xs font-semibold text-accent-foreground focus-visible:outline focus-visible:outline-primary">
        <span className="group-open:hidden">{t("timeline.showOutput")}</span>
        <span className="hidden group-open:inline">{t("timeline.hideOutput")}</span>
        <span className={`${className} block font-normal group-open:hidden`}>{excerpt}…</span>
      </summary>
      <p className={className}>{value}</p>
    </details>
  );
}
