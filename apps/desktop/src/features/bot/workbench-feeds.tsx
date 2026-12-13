import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  Input,
  StatCard,
} from "@kipivo/ui/web";
import { TaskResult } from "./bot-workbench-result";
import type { WorkbenchEvents, WorkbenchProps } from "./use-workbench-events";
import { useState, type ReactNode } from "react";
import type { BotDeskEvent } from "@kipivo/protocol/domain";

type EventView = WorkbenchEvents["today"]["view"];
function eventColor(item: BotDeskEvent) {
  const warning =
    item.kind === "approval" ||
    item.state === "denied" ||
    item.state === "failed" ||
    item.state === "blocked" ||
    item.check === "failed";

  if (warning) return "bg-warning";
  if (item.active) return "bg-info";
  return item.state === "succeeded" || item.state === "merged"
    ? "bg-success"
    : "bg-muted-foreground/45";
}
function WorkbenchRow({ item, events }: { item: BotDeskEvent; events: EventView }) {
  const { tab, active, open, label, status } = events;
  const t = useTranslations();
  const { locale } = useLocale();
  const when = (iso: string) =>
    new Date(iso).toLocaleString(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  return (
    <button
      className="flex w-full cursor-pointer items-start gap-2.5 rounded-control px-2.5 py-2.5 text-left transition-colors hover:bg-muted/65 focus-visible:outline-2 focus-visible:outline-ring aria-current:bg-accent aria-current:text-accent-foreground"
      type="button"
      aria-current={tab === "results" && item.id === active?.id}
      onClick={() => open(item)}
    >
      <span className={`mt-1.5 size-2 shrink-0 rounded-full ${eventColor(item)}`} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-foreground">
          {item.title || label(item) || item.id}
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {item.title ? label(item) + " · " : ""}
          {status(item)}
          {item.check && item.check !== "unconfigured"
            ? " · " +
              t("desk.checkLabel") +
              " " +
              t(`status.${item.check as "passed" | "failed" | "running"}`)
            : ""}
        </span>
        {tab === "results" && (
          <span className="text-[11px] text-muted-foreground tabular-nums">{when(item.at)}</span>
        )}
      </span>
      {tab !== "results" && (
        <time className="shrink-0 text-xs text-muted-foreground tabular-nums" dateTime={item.at}>
          {item.kind === "approval" && t("desk.due") + " "}
          {when(item.at)}
        </time>
      )}
    </button>
  );
}

function renderRow(events: EventView) {
  return (item: BotDeskEvent) => (
    <WorkbenchRow key={item.kind + item.id} item={item} events={events} />
  );
}
type Search = WorkbenchEvents["center"]["search"];
function TaskSearch({ search: { query, setQuery }, width }: { search: Search; width: string }) {
  const t = useTranslations();
  return (
    <Input
      type="search"
      value={query}
      placeholder={t("desk.search")}
      aria-label={t("desk.search")}
      className={`h-9 text-sm ${width}`}
      onChange={(e) => setQuery(e.target.value)}
    />
  );
}
export function TaskCenter({ events }: { events: WorkbenchEvents["center"] }) {
  const { brief, matches } = events;
  const row = renderRow(events.view);
  const t = useTranslations();
  const tones = { attention: "warning", working: "info", finished: "success" } as const;
  return (
    <div className="space-y-4">
      <TaskSearch search={events.search} width="max-w-sm" />
      <div className="grid gap-4 lg:grid-cols-3">
        {(["attention", "working", "finished"] as const).map((key) => {
          const items = brief[key].filter(matches);
          return (
            <Feed
              key={key}
              tone={tones[key]}
              title={t(`desk.${key}`)}
              empty={t("desk.empty")}
              items={items.map(row)}
            />
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">{t("desk.briefHelp")}</p>
    </div>
  );
}
export function Today({
  events,
  brief,
  onOpen,
  summary,
}: Pick<WorkbenchProps, "onOpen"> & {
  summary: string;
  brief: WorkbenchEvents["center"]["brief"];
  events: WorkbenchEvents["today"];
}) {
  const { focus, rows, switchTab } = events;
  const row = renderRow(events.view);
  const t = useTranslations();
  const { locale } = useLocale();
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {new Date().toLocaleDateString(locale, {
              weekday: "long",
              month: "long",
              day: "numeric",
            })}
          </h1>
          <button
            type="button"
            className="mt-1 cursor-pointer text-left text-xs text-muted-foreground transition-colors hover:text-foreground hover:underline"
            onClick={() => switchTab("center")}
          >
            <span role="status">{summary}</span>
          </button>
        </div>
        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label={t("desk.actions")}
        >
          {focus &&
            (["jobs", "plans", "automations"] as const).map((key) => (
              <Button
                size="sm"
                variant="secondary"
                key={key}
                onClick={() =>
                  onOpen({
                    id: crypto.randomUUID(),
                    workspaceId: focus.workspaceId,
                    botId: focus.botId,
                    tab: key,
                  })
                }
              >
                {t(`desk.${key}`)}
              </Button>
            ))}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          label={t("desk.attention")}
          value={brief.attention.length}
          format={(n) => String(Math.round(n))}
          onClick={() => switchTab("center")}
        />
        <StatCard
          label={t("desk.working")}
          value={brief.working.length}
          format={(n) => String(Math.round(n))}
          onClick={() => switchTab("center")}
        />
        <StatCard
          label={t("desk.finished")}
          value={brief.finished.length}
          format={(n) => String(Math.round(n))}
          onClick={() => switchTab("results")}
        />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Feed
          tone="warning"
          title={t("desk.approval")}
          empty={t("desk.noApprovals")}
          items={rows.approvals.map(row)}
        />
        <Feed
          tone="info"
          title={t("desk.todos")}
          empty={t("desk.noTodos")}
          items={rows.todos.map(row)}
        />
        <Feed
          tone="success"
          title={t("desk.recent")}
          empty={t("desk.noRuns")}
          items={rows.results.slice(0, 5).map(row)}
          extra={
            <Button variant="ghost" size="sm" onClick={() => switchTab("results")}>
              {t("desk.viewAll")} →
            </Button>
          }
        />
        <Feed
          tone="neutral"
          title={t("desk.activity")}
          empty={t("desk.noActivity")}
          items={rows.activity.map(row)}
        />
      </div>
    </div>
  );
}
export function Results({
  events,
  refresh,
  onOpen,
  onRun,
  rpc,
  userId,
}: Pick<WorkbenchProps, "onOpen" | "onRun" | "rpc" | "userId"> & {
  events: WorkbenchEvents["results"];
  refresh: WorkbenchProps["activity"]["refresh"];
}) {
  const {
    results,
    view: { active, label, status },
  } = events;
  const row = renderRow(events.view);
  const t = useTranslations();
  return (
    <div className="grid gap-4 md:grid-cols-[minmax(15rem,30%)_1fr]">
      <Card className="min-w-0">
        <CardContent className="space-y-2.5 p-3">
          <TaskSearch search={events.search} width="max-w-none" />
          <div className="max-h-[65vh] space-y-0.5 overflow-y-auto">
            {results.length ? (
              results.map(row)
            ) : (
              <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                {t("desk.empty")}
              </p>
            )}
          </div>
        </CardContent>
      </Card>
      <Card className="min-w-0">
        <CardContent className="p-4">
          {active ? (
            <TaskResult
              key={JSON.stringify([active.id, active.at, refresh])}
              event={active}
              onFollow={(threadId) =>
                onOpen({
                  id: crypto.randomUUID(),
                  botId: active.botId,
                  workspaceId: active.workspaceId,
                  projectId: active.projectId,
                  threadId,
                  followRun: active.id,
                })
              }
              caption={label(active) + " · " + status(active)}
              rpc={rpc}
              userId={userId}
              onRun={() => onRun(active.workspaceId, active.id)}
            />
          ) : (
            <EmptyState title={t("desk.results")} text={t("desk.empty")} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
function Feed({
  title,
  items,
  empty,
  extra,
  tone = "neutral",
}: {
  title: string;
  items: ReactNode[];
  empty: string;
  extra?: ReactNode;
  tone?: "neutral" | "info" | "success" | "warning";
}) {
  const [count, setCount] = useState(5);
  const t = useTranslations();
  return (
    <Card className="min-w-0">
      <CardHeader
        title={
          <span className="flex items-center gap-2 text-sm font-semibold">
            <span>{title}</span>
            {!extra && (
              <Badge size="sm" tone={items.length > 0 ? tone : "neutral"}>
                {items.length}
              </Badge>
            )}
          </span>
        }
        action={extra}
      />
      <CardContent className="px-2.5 py-2">
        {items.length ? (
          <div className="divide-y divide-border/50">{items.slice(0, count)}</div>
        ) : (
          <p className="px-2 py-5 text-xs text-muted-foreground">{empty}</p>
        )}
        {items.length > count && (
          <div className="pt-2">
            <Button variant="ghost" size="sm" onClick={() => setCount(count + 10)}>
              {t("desk.more")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
