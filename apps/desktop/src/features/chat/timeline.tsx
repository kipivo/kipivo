import type { AgentStep } from "@kipivo/client/agent";
import { useTranslations } from "@kipivo/i18n/desktop";
import {
  AlertCircle,
  Check,
  ChevronRight,
  CircleDashed,
  Clock3,
  FilePenLine,
  FolderSearch,
  Globe,
  ListChecks,
  LoaderCircle,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";
import { memo, useEffect, useState } from "react";
import type { Run, Task } from "./library.js";

const icons = {
  read: FolderSearch,
  list: FolderSearch,
  search: Search,
  browser: Globe,
  edit: FilePenLine,
  command: Terminal,
  check: ListChecks,
  tool: Wrench,
};
function groups(steps: AgentStep[]) {
  const rows: AgentStep[][] = [];
  const investigation = (s: AgentStep) =>
    ["read", "search", "list"].includes(s.kind) && ["succeeded", "unknown"].includes(s.status);
  for (const s of steps) {
    const last = rows.at(-1);
    if (last && investigation(last[0]!) && investigation(s)) last.push(s);
    else rows.push([s]);
  }
  return rows;
}

export function Step({ step }: { step: AgentStep }) {
  const t = useTranslations("app");
  const Icon = icons[step.kind];
  const Status =
    step.status === "succeeded"
      ? Check
      : step.status === "running"
        ? LoaderCircle
        : step.status === "unknown"
          ? CircleDashed
          : AlertCircle;
  return (
    <div className="flex min-w-0 items-center gap-2 py-1.5 text-xs text-secondary">
      <Icon size={14} className="shrink-0" />
      <span className="shrink-0">{t(`timeline.${step.kind}`)}</span>
      {step.file && (
        <span className="truncate font-mono" title={step.file}>
          {step.file}
        </span>
      )}
      <span
        className={
          "ml-auto flex shrink-0 items-center gap-1 " +
          (step.status === "failed" || step.status === "denied" ? "text-accent" : "")
        }
      >
        <Status size={13} className={step.status === "running" ? "motion-safe:animate-spin" : ""} />
        {t(`timeline.${step.status}`)}
      </span>
    </div>
  );
}

export function Elapsed({ run }: { run: Run }) {
  const t = useTranslations("app");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (run.status !== "running") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [run.status]);
  if (!run.ended && run.status !== "running") return null;
  return (
    <span className="inline-flex items-center gap-1 tabular-nums">
      <Clock3 size={12} />
      {t("timeline.duration", {
        seconds: Math.max(0, Math.round(((run.ended ?? now) - run.started) / 1000)),
      })}
    </span>
  );
}

export const Timeline = memo(function Timeline({ run, role }: { run: Run; role?: Task["role"] }) {
  const t = useTranslations("app");
  const hasSteps = run.steps.length > 0;
  const activeStep = run.steps.findLast((step) => step.status === "running");
  const failed = run.steps.some((s) => s.status === "failed" || s.status === "denied");
  const summary = (
    <>
      {role && <span className="shrink-0 font-medium text-ink">{t(`tasks.${role}`)}</span>}
      <span className="truncate font-medium">{run.model}</span>
      {hasSteps && <span>{t("timeline.steps", { count: run.steps.length })}</span>}
      <Elapsed run={run} />
      {run.status === "running" && activeStep ? (
        <span>{t(`timeline.${activeStep.kind}`)}</span>
      ) : (
        run.status !== "done" && <span>{t(`timeline.${run.status}`)}</span>
      )}
      {failed && (
        <AlertCircle size={13} className="text-accent" aria-label={t("timeline.failed")} />
      )}
    </>
  );
  return (
    <div className="mt-3 text-xs text-secondary">
      {run.references.length > 0 && (
        <p className="mb-2 truncate text-right">{run.references.join(" · ")}</p>
      )}
      {hasSteps ? (
        <details className="group/steps">
          <summary className="flex w-fit max-w-full cursor-pointer list-none items-center gap-2 py-1.5 hover:text-ink">
            <ChevronRight size={14} className="shrink-0 group-open/steps:rotate-90" />
            {summary}
          </summary>
          <div className="my-1 ml-1.5 max-h-72 overflow-auto border-l border-line pl-3">
            {groups(run.steps).map((row) =>
              row.length === 1 ? (
                <Step key={row[0]!.id} step={row[0]!} />
              ) : (
                <details key={row[0]!.id}>
                  <summary className="cursor-pointer py-1.5">
                    {t("timeline.explore", { count: row.length })}
                  </summary>
                  {row.map((step) => (
                    <Step key={step.id} step={step} />
                  ))}
                </details>
              ),
            )}
          </div>
        </details>
      ) : (
        <div className="flex items-center gap-2">{summary}</div>
      )}
    </div>
  );
});
