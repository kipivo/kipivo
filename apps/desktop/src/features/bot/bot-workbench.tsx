import { useTranslations } from "@kipivo/i18n/desktop";
import { Alert, Button, Select } from "@kipivo/ui/web";
import { useWorkbenchEvents, type WorkbenchProps } from "./use-workbench-events";
import { Health } from "./workbench-health";
import { TaskCenter, Today, Results } from "./workbench-feeds";
import { WorkbenchWatch } from "./workbench-watch";

const ALL_BOTS = "__all__";

export function BotWorkbench(props: WorkbenchProps) {
  const { activity, rpc, userId, onOpen, onChat, onSettings, onRun, onReconnect } = props;
  const events = useWorkbenchEvents(props);
  const { tab, switchTab, bot, setBot, selected } = events.navigation;
  const { brief } = events.center;
  const t = useTranslations();
  const { data, error, refresh, reload } = activity;
  const summary = t("desk.brief", {
    working: brief.working.length,
    attention: brief.attention.length,
    finished: brief.finished.length,
  });
  const botOptions = [
    { value: ALL_BOTS, label: t("desk.all") },
    ...(data?.bots.map((b) => ({ value: b.botId, label: b.name })) ?? []),
  ];

  return (
    <section className="min-w-0 flex-1 overflow-y-auto bg-background px-6 py-5 text-sm">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
          <nav className="flex flex-wrap items-center gap-0.5 rounded-lg border border-border/70 bg-muted/65 p-0.5">
            {(["today", "center", "results", "health"] as const).map((key) => {
              const active = tab === key;
              return (
                <Button
                  key={key}
                  variant="ghost"
                  size="sm"
                  className={
                    active
                      ? "h-7 bg-card px-3 text-foreground shadow-xs hover:bg-card"
                      : "h-7 px-3 text-muted-foreground hover:text-foreground"
                  }
                  aria-pressed={active}
                  onClick={() => switchTab(key)}
                >
                  {t(`desk.${key}`)}
                </Button>
              );
            })}
          </nav>
          <div className="flex flex-wrap items-center gap-2">
            {tab !== "health" && (
              <Select
                size="sm"
                className="w-44"
                aria-label={t("desk.choose")}
                value={selected?.botId ?? ALL_BOTS}
                options={botOptions}
                onChange={(value) => setBot(value === ALL_BOTS ? "" : value)}
              />
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                reload();
                if (error) onReconnect();
              }}
            >
              {t("desk.refresh")}
            </Button>
            <Button size="sm" variant="primary" onClick={onChat}>
              {t("desk.chat")}
            </Button>
          </div>
        </header>
        {error ? (
          <Alert tone="error">{t("desk.failed")}</Alert>
        ) : !data ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("bot.wait")}</p>
        ) : null}
        {tab === "center" && data && (
          <>
            <p role="status" className="text-xs text-muted-foreground">
              {summary}
            </p>
            <TaskCenter events={events.center} />
          </>
        )}
        {tab === "today" && data && (
          <Today events={events.today} brief={brief} onOpen={onOpen} summary={summary} />
        )}
        {data && (tab === "today" || tab === "center") && (
          <WorkbenchWatch activity={activity} bot={bot} bots={data.bots} onOpen={onOpen} />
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
