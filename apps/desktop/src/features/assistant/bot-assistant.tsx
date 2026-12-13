import { BotOperations } from "./bot-operations";
import { Button } from "@kipivo/ui/web";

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
    <div className="min-h-0 flex-1 overflow-y-auto p-4 text-sm">
      <fieldset className="mx-auto min-w-0 max-w-3xl space-y-4" disabled={busy}>
        <div className={row}>
          {(["review", "goals", "notes", "operations", "settings"] as const).map((k) => (
            <Button
              key={k}
              size="sm"
              variant={tab === k ? "secondary" : "ghost"}
              onClick={() => setTab(k)}
            >
              {t(`assistant.${k}`)}
              {k === "review" && unread ? " · " + unread : ""}
            </Button>
          ))}
          <Button
            size="sm"
            className="ml-auto"
            variant="ghost"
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
          <p role="alert" className="text-destructive">
            {t("assistant.error")}
          </p>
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
