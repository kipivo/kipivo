import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { TaskResult } from "./bot-workbench-result";
import type { WorkbenchEvents, WorkbenchProps } from "./use-workbench-events";
import { useState, type ReactNode } from "react";
import type { BotDeskEvent } from "@kipivo/protocol/domain";
const field = "max-w-52 rounded-md border border-border bg-background px-2 py-1.5 text-sm";

type EventView = Pick<WorkbenchEvents, "tab" | "active" | "open" | "label" | "status">;
function eventColor(item: BotDeskEvent) {
  const warning =
    item.kind === "approval" ||
    item.state === "denied" ||
    item.state === "failed" ||
    item.state === "blocked" ||
    item.check === "failed";

  if (warning) return "bg-amber-500";
  if (item.active) return "bg-blue-500";
  return item.state === "succeeded" || item.state === "merged"
    ? "bg-emerald-600"
    : "bg-muted-foreground/50";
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
      className="flex w-full items-start gap-2 border-b border-border/70 px-2 py-3 text-left last:border-b-0 hover:bg-muted/60 focus-visible:outline-primary aria-current:bg-muted"
      type="button"
      aria-current={tab === "results" && item.id === active?.id}

      onClick={() => open(item)}
    >
      <span className={`mt-1.5 size-2 shrink-0 rounded-full ${eventColor(item)}`} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{item.title || label(item) || item.id}</span>
        <span className="mt-1 block truncate text-xs text-muted-foreground">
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
          <span className="text-xs text-muted-foreground">{when(item.at)}</span>
        )}
      </span>
      {tab !== "results" && (
        <time className="text-xs text-muted-foreground" dateTime={item.at}>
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
type Search = Pick<WorkbenchEvents, "query" | "setQuery">;
function TaskSearch({ events: { query, setQuery }, width }: { events: Search; width: string }) {
  const t = useTranslations();
  return (
    <input
      type="search"
      value={query}
      placeholder={t("desk.search")}
      aria-label={t("desk.search")}
      className={field + " w-full " + width}
      onChange={(e) => setQuery(e.target.value)}
    />
  );
}
export function TaskCenter({
  events,
}: {
  events: EventView & Search & Pick<WorkbenchEvents, "brief" | "matches">;
}) {
  const { brief, matches } = events;
  const row = renderRow(events);
  const t = useTranslations();
  return (
    <>
      <TaskSearch events={events} width="max-w-sm" />{" "}
      <div className="grid gap-6 lg:grid-cols-3">
        {(["attention", "working", "finished"] as const).map((key) => {
          const items = brief[key].filter(matches);
          return (
            <div key={key} className="min-w-0">
              <Feed title={t(`desk.${key}`)} empty={t("desk.empty")} items={items.map(row)} />
            </div>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">{t("desk.briefHelp")}</p>
    </>
  );
}
export function Today({
  events,
  onOpen,
  onSettings,
  onBots,
}: Pick<WorkbenchProps, "onOpen" | "onSettings" | "onBots"> & {
  events: EventView & Pick<WorkbenchEvents, "focus" | "rows" | "switchTab">;
}) {
  const { focus, rows, switchTab } = events;
  const row = renderRow(events);
  const t = useTranslations();
  const { locale } = useLocale();
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-semibold tracking-tight">
          {new Date().toLocaleDateString(locale, {
            weekday: "long",
            month: "long",
            day: "numeric",
          })}
        </h1>
        <div className="flex items-center gap-1" role="group" aria-label={t("desk.actions")}>
          {focus &&
            (["jobs", "plans", "automations"] as const).map((key) => (
              <Button
                size="sm"
                variant="ghost"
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
          <Button variant="secondary" size="sm" onClick={onBots}>
            {t("bot.title")}
          </Button>
          <Button variant="ghost" size="sm" onClick={onSettings}>
            {t("cockpit.settings")}
          </Button>
        </div>
      </div>
      <div className="grid gap-7 md:grid-cols-2">
        <Feed
          title={t("desk.approval")}
          empty={t("desk.noApprovals")}
          items={rows.approvals.map(row)}
        />
        <Feed title={t("desk.todos")} empty={t("desk.noTodos")} items={rows.todos.map(row)} />
        <Feed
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
          title={t("desk.activity")}
          empty={t("desk.noActivity")}
          items={rows.activity.map(row)}
        />
      </div>
    </>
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
  events: EventView & Search & Pick<WorkbenchEvents, "results">;
  refresh: WorkbenchProps["activity"]["refresh"];
}) {
  const { results, active, label, status } = events;
  const row = renderRow(events);
  const t = useTranslations();
  return (
    <div className="grid gap-6 md:grid-cols-[minmax(14rem,28%)_1fr]">
      <aside className="min-w-0 space-y-2 border-r border-border pr-4">
        <TaskSearch events={events} width="max-w-none" />{" "}
        <div className="max-h-[65vh] overflow-y-auto">{results.map(row)}</div>
      </aside>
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
        <p>{t("desk.empty")}</p>
      )}
    </div>
  );
}
function Feed({
  title,
  items,
  empty,
  extra,
}: {
  title: string;
  items: ReactNode[];
  empty: string;
  extra?: ReactNode;
}) {
  const [count, setCount] = useState(5);
  const t = useTranslations();
  return (
    <section className="min-w-0">
      <div className="flex min-h-9 items-center gap-2 border-b border-border pb-2">
        <h2 className="flex-1 font-semibold">
          {title}
          {!extra && (
            <span className="ml-2 font-normal tabular-nums text-muted-foreground">
              {items.length}
            </span>
          )}
        </h2>
        {extra}
      </div>
      {items.length ? items.slice(0, count) : <p className="py-5 text-muted-foreground">{empty}</p>}
      {items.length > count && (
        <Button variant="ghost" size="sm" onClick={() => setCount(count + 10)}>
          {t("desk.more")}
        </Button>
      )}
    </section>
  );
}
