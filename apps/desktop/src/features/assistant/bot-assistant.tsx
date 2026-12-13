import { BotOperations } from "./bot-operations";
import { Alert, Badge, Button } from "@kipivo/ui/web";

import { row } from "./assistant-styles";
import { AssistantReview } from "./assistant-review";
import { AssistantSettings } from "./assistant-settings";
import { AssistantGoals } from "./assistant-goals";
import { AssistantNotes } from "./assistant-notes";

import { useBotAssistantPane } from "./use-bot-assistant";
export function BotAssistantPane(props: Parameters<typeof useBotAssistantPane>[0]) {
  const state = useBotAssistantPane(props);
  const {
    busy,
    tab,
    setTab,
    t,
    unread,
    perform,
    api,
    scope,
    report,
    error,
    p,
    rpc,
    bot,
    job,
    run,
    review,
    settings,
    goals,
    notes,
  } = state;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-background p-5 text-sm">
      <fieldset className="mx-auto min-w-0 max-w-3xl space-y-5" disabled={busy}>
        <div className={row}>
          <div className="flex flex-wrap items-center gap-0.5 rounded-lg border border-border/70 bg-muted/65 p-0.5">
            {(["review", "goals", "notes", "operations", "settings"] as const).map((k) => {
              const active = tab === k;
              return (
                <Button
                  key={k}
                  size="sm"
                  variant="ghost"
                  className={
                    active
                      ? "h-7 bg-card px-2.5 text-foreground shadow-xs hover:bg-card"
                      : "h-7 px-2.5 text-muted-foreground hover:text-foreground"
                  }
                  onClick={() => setTab(k)}
                >
                  <span>{t(`assistant.${k}`)}</span>
                  {k === "review" && unread ? (
                    <Badge size="sm" tone="warning" className="ml-1.5">
                      {unread}
                    </Badge>
                  ) : null}
                </Button>
              );
            })}
          </div>
          <Button
            size="sm"
            className="ml-auto"
            variant="secondary"
            onClick={() => void perform(() => api.report(scope))}
          >
            {t("assistant.refresh")}
          </Button>
          {report?.policy.enabled && (
            <Button size="sm" onClick={() => void perform(() => api.scan(scope))}>
              {t("assistant.scan")}
            </Button>
          )}
        </div>
        {error && (
          <Alert tone="error" className="text-xs">
            {t("assistant.error")}
          </Alert>
        )}
        {report && p && (
          <>
            {tab === "operations" && (
              <BotOperations
                rpc={rpc}
                bot={bot}
                job={job}
                run={run}
                report={report}
                enabled={report.policy.enabled}
              />
            )}
            {tab === "review" && review && <AssistantReview {...review} />}
            {tab === "settings" && settings && <AssistantSettings {...settings} />}
            {tab === "goals" && goals && <AssistantGoals {...goals} />}
            {tab === "notes" && notes && <AssistantNotes {...notes} />}
          </>
        )}
      </fieldset>
    </div>
  );
}
