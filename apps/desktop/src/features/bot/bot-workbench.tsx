import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { useWorkbenchEvents, type WorkbenchProps } from "./use-workbench-events";
import { Health } from "./workbench-health";
import { TaskCenter, Today, Results } from "./workbench-feeds";
import { WorkbenchWatch } from "./workbench-watch";
const field = "max-w-52 rounded-md border border-border bg-background px-2 py-1.5 text-sm";

export function BotWorkbench(props: WorkbenchProps) {
  const { activity, rpc, userId, onOpen, onChat, onSettings, onBots, onRun, onReconnect } = props;
  const events = useWorkbenchEvents(props);
  const { tab, showCenter, switchTab, bot, setBot, selected } = events.navigation;
  const { brief } = events.center;
  const t = useTranslations();
  const { data, error, refresh, reload } = activity;
  const summary = t("desk.brief", {
    working: brief.working.length,
    attention: brief.attention.length,
    finished: brief.finished.length,
  });
  return (
    <section className="min-w-0 flex-1 overflow-y-auto rounded-lg border border-border bg-card px-5 py-4 text-sm">
      <div className="mx-auto max-w-6xl space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <nav className="flex flex-wrap gap-1">
            {(["today", "center", "results", "health"] as const).map((key) => (
              <Button
                key={key}
                variant={tab === key ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={tab === key}
                onClick={() => switchTab(key)}
              >
                {t(`desk.${key}`)}
              </Button>
            ))}
          </nav>
          <div className="flex items-center gap-2">
            {tab !== "health" && (
              <select
                aria-label={t("desk.choose")}
                value={selected?.botId ?? ""}
                className={field}
                onChange={(e) => setBot(e.target.value)}
              >
                <option value="">{t("desk.all")}</option>
                {data?.bots.map((b) => (
                  <option key={b.botId} value={b.botId}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                reload();
                if (error) onReconnect();
              }}
            >
              {t("desk.refresh")}
            </Button>
            <Button size="sm" onClick={onChat}>
              {t("desk.chat")}
            </Button>
          </div>
        </header>
        {error ? <p role="alert">{t("desk.failed")}</p> : !data ? <p>{t("bot.wait")}</p> : null}
        {data && (tab === "today" || tab === "center") && (
          <button
            type="button"
            className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-muted/25 px-4 py-3 text-left hover:bg-muted"
            onClick={showCenter}
          >
            <span role="status" className="text-sm font-medium">
              {summary}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {tab === "today" ? t("desk.center") + " →" : t("desk.localBrief")}
            </span>
          </button>
        )}
        {data && (tab === "today" || tab === "center") && (
          <WorkbenchWatch activity={activity} bot={bot} bots={data.bots} onOpen={onOpen} />
        )}

        {tab === "center" && data && <TaskCenter events={events.center} />}
        {tab === "today" && data && (
          <Today events={events.today} onOpen={onOpen} onSettings={onSettings} onBots={onBots} />
        )}
        {tab === "results" && data && (
          <Results
            events={events.results}
            onOpen={onOpen}
            onRun={onRun}
            refresh={refresh}
            rpc={rpc}
            userId={userId}
          />
        )}
        {tab === "health" && (
          <Health key={refresh} data={data} rpc={rpc} onSettings={onSettings} onOpen={onOpen} />
        )}
      </div>
    </section>
  );
}
