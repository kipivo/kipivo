import type { CoreRpcClient } from "@kipivo/client";
import { jobBoard, jobReport } from "@kipivo/client";
import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import type { BotJob } from "@kipivo/protocol/domain";
import { Badge, Button, Checkbox, Input } from "@kipivo/ui/web";
import { useState, useEffect } from "react";

type Report = ReturnType<typeof jobReport>;
function Progress({ item }: { item: Pick<Report, "completed" | "total" | "percent"> }) {
  const t = useTranslations();
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span>
          {t("jobs.progress")} · {item.completed}/{item.total}
        </span>
        <span className="tabular-nums">{item.percent}%</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary" style={{ width: `${item.percent}%` }} />
      </div>
    </div>
  );
}

export function JobBoard({ jobs, open }: { jobs: BotJob[]; open: (id: string) => void }) {
  const t = useTranslations();
  const { locale } = useLocale();
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState(false);
  const needle = query.trim().toLowerCase();
  const lanes = jobBoard(
    jobs.filter(
      (j) =>
        !needle ||
        [j.title, j.id, ...j.steps.flatMap((s) => [s.botName, s.botId, s.id])].some((v) =>
          v.toLowerCase().includes(needle),
        ),
    ),
    Date.now(),
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input
          type="search"
          className="h-9 min-w-40 flex-1 text-sm"
          aria-label={t("jobs.search")}
          placeholder={t("jobs.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Checkbox
          checked={closed}
          label={`${t("jobs.showClosed")} (${lanes.find((l) => l.lane === "finished")?.jobs.length})`}
          onChange={(e) => setClosed(e.target.checked)}
        />
      </div>
      <div
        className="grid items-start gap-3"
        style={{ gridTemplateColumns: "repeat(auto-fit,minmax(min(100%, 215px),1fr))" }}
      >
        {lanes
          .filter((l) => l.lane !== "finished" || closed || needle)
          .map(({ lane, jobs: items }) => (
            <section
              key={lane}
              className="min-w-0 space-y-3 rounded-panel border border-border/70 bg-muted/40 p-3"
            >
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <span
                  aria-hidden
                  className={`size-2 rounded-full ${lane === "attention" ? "bg-warning" : lane === "working" ? "bg-info" : lane === "finished" ? "bg-success" : "bg-muted-foreground"}`}
                />
                {t(`jobs.lanes.${lane}`)}
                <Badge size="sm" tone="neutral" className="ml-auto">
                  {items.length}
                </Badge>
              </h3>
              {!items.length && (
                <p className="p-3 text-center text-xs text-muted-foreground">{t("jobs.empty")}</p>
              )}
              {items.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  onClick={() => open(item.id)}
                  className="block w-full cursor-pointer space-y-3 rounded-panel border border-border bg-card p-3.5 text-left shadow-xs transition-colors [overflow-wrap:anywhere] hover:border-ring/50"
                >
                  <div>
                    <div className="mb-1 text-xs text-muted-foreground">
                      {t(`jobs.status.${item.status}`)}
                    </div>
                    <strong className="text-foreground">{item.title}</strong>
                  </div>
                  <Progress item={item} />
                  <div className="text-xs text-muted-foreground">{item.assignees.join(" · ")}</div>
                  {item.reviewAt && lane !== "finished" && (
                    <div
                      className={
                        item.due
                          ? "text-xs font-medium text-warning"
                          : "text-xs text-muted-foreground"
                      }
                    >
                      {t(item.due ? "jobs.status.review_due" : "jobs.reviewAt")} ·{" "}
                      {new Date(item.reviewAt).toLocaleString(locale, {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </div>
                  )}
                  {lane !== "finished" && (
                    <div className="border-t border-border/70 pt-2 text-xs font-medium text-foreground">
                      {t(`jobs.next.${item.next}`)}
                      {item.focus && ` · ${item.focus}`}
                    </div>
                  )}
                </button>
              ))}
            </section>
          ))}
      </div>
    </div>
  );
}

export function JobReport({ job }: { job: BotJob }) {
  const t = useTranslations();
  const report = jobReport(job, Date.now());
  return (
    <div className="space-y-3 rounded-panel border border-border bg-card p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{t("jobs.report")}</strong>
        {report.due && (
          <Badge size="sm" tone="warning">
            {t("jobs.status.review_due")}
          </Badge>
        )}
      </div>
      <Progress item={report} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {t("jobs.status.running")} {report.running}
        </span>
        <span>
          {t("jobs.status.awaiting_approval")} {report.awaitingApproval}
        </span>
        <span>
          {t("jobs.status.review_ready")} {report.awaitingReview}
        </span>
        <span>
          {t("jobs.issues")} {report.issues}
        </span>
      </div>
      {!!report.ready.length && (
        <p className="text-xs">
          {t("jobs.ready")} · {report.ready.join(", ")}
        </p>
      )}
      {report.next !== "closed" && (
        <div className="flex flex-wrap items-center gap-2">
          <span>
            {t("jobs.nextAction")} · {t(`jobs.next.${report.next}`)}
          </span>
          {report.focus && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => document.getElementById("goal-step-" + report.focus)?.focus()}
            >
              {t("jobs.focus")} · {report.focus}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function JobUpdates({
  bot,
  rpc,
  threadId,
  open,
  busy,
}: {
  bot: { id: string; workspaceId: string };
  rpc: CoreRpcClient;
  threadId: string;
  open: (id: string) => void;
  busy: boolean;
}) {
  const t = useTranslations();
  const [updates, setUpdates] = useState<Awaited<ReturnType<CoreRpcClient["botJobs"]["updates"]>>>(
    [],
  );
  useEffect(() => {
    let live = true,
      loading = false;
    async function refresh() {
      if (loading || document.hidden) return;
      loading = true;
      try {
        const rows = await rpc.botJobs.updates({
          botId: bot.id,
          workspaceId: bot.workspaceId,
          threadId,
        });
        if (live) setUpdates(rows);
      } catch {
        if (live) setUpdates([]);
      } finally {
        loading = false;
      }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 10000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [rpc, bot.id, bot.workspaceId, threadId]);
  if (!updates.length) return null;
  return (
    <div className="mx-auto mb-4 max-w-3xl space-y-2">
      <h3 className="text-xs font-semibold text-muted-foreground">{t("jobs.report")}</h3>
      {updates.map((row) => (
        <button
          key={row.id}
          type="button"
          disabled={busy}
          onClick={() => open(row.id)}
          className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-border p-3 text-left text-xs hover:bg-muted"
        >
          <strong className="mr-auto">{row.title}</strong>
          <span>
            {row.completed}/{row.total} · {t(`jobs.status.${row.status}`)}
          </span>
          {row.approvals > 0 && (
            <span>
              {t("jobs.status.awaiting_approval")} {row.approvals}
            </span>
          )}
          {row.status !== "completed" && row.reviewAt && Date.parse(row.reviewAt) <= Date.now() && (
            <span>{t("jobs.status.review_due")}</span>
          )}
        </button>
      ))}
    </div>
  );
}
