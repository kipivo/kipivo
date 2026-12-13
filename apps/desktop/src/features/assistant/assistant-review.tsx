import { useTranslations } from "@kipivo/i18n/desktop";
import { assistantTarget, assistantViews, reminderOptions } from "../../lib/assistant-inbox";
import { Button } from "@kipivo/ui/web";
import { botField as field } from "../bot/bot-settings";

import { panel, muted, row } from "./assistant-styles";
import type { BotAssistantPaneState } from "./use-bot-assistant";

export function AssistantReview({
  panelData: { perform, api, scope, report },
  requested,
  byView,
  setTab,
  view,
  setRequested,
  setView,
  setNow,
  query,
  setQuery,
  ids,
  rows,
  now,
  focusRef,
  run,
  open,
  draft,
}: NonNullable<BotAssistantPaneState["review"]>) {
  const t = useTranslations();
  return (
    <>
      <details className={panel} open={!requested && byView.inbox.length === 0}>
        <summary className="cursor-pointer font-medium">{t("assistant.today")}</summary>
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead>
              <tr>
                <th />
                {(["finished", "failed", "pending", "decisions", "progress"] as const).map((k) => (
                  <th className="p-1" key={k}>
                    {t(`assistant.${k}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.daily.map((d) => (
                <tr key={d.day} className="border-t border-border">
                  <th className="p-1 text-left font-normal">{d.day}</th>
                  <td>{d.finished}</td>
                  <td>{d.failed}</td>
                  <td>{d.pending}</td>
                  <td>{d.decisions}</td>
                  <td>{d.progress}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      {!report.policy.enabled && (
        <Button variant="secondary" onClick={() => setTab("settings")}>
          {t("assistant.enabled")}
        </Button>
      )}
      <div className="space-y-2">
        <div className={row}>
          {assistantViews.map((key) => (
            <Button
              key={key}
              size="sm"
              variant={view === key ? "secondary" : "ghost"}
              aria-pressed={view === key}
              onClick={() => {
                setRequested(undefined);
                setView(key);
                setNow(Date.now());
              }}
            >
              {t(`assistant.${key}`)} · {byView[key].length}
            </Button>
          ))}
        </div>
        <div className={row}>
          <input
            type="search"
            className={field + " min-w-40 flex-1"}
            aria-label={t("assistant.search")}
            placeholder={t("assistant.search")}
            value={query}
            onChange={(e) => {
              setRequested(undefined);
              setQuery(e.target.value);
            }}
          />
          {ids.length > 1 && (
            <Button
              size="sm"
              variant="ghost"
              title={t("assistant.bulkHint")}
              onClick={() => void perform(() => api.dismissMany({ ...scope, ids }))}
            >
              {t("assistant.dismissShown")} · {ids.length}
            </Button>
          )}
        </div>
      </div>
      {requested && !rows.some((e) => e.id === requested) && (
        <p role="status">{t("assistant.unavailableEvent")}</p>
      )}
      {!rows.length && <p className={muted}>{t("assistant.empty")}</p>}
      {rows.map((e) => {
        const target = assistantTarget(e, report.goals);
        const options = reminderOptions(e, now);
        return (
          <article
            key={e.id}
            ref={e.id === requested ? focusRef : undefined}
            tabIndex={-1}
            className={panel + (e.id === requested ? " ring-2 ring-primary" : "")}
          >
            <div className={row}>
              <strong>{t(`assistant.kinds.${e.kind}`)}</strong>
              <span className="ml-auto text-xs text-muted-foreground">
                {new Date(e.at).toLocaleString()}
              </span>
            </div>
            <p className={muted}>
              {e.source} ·{" "}
              {e.via === "pending" ? t("assistant.processing") : t(`assistant.${e.via}`)}
              {e.delivery !== "pending" && " · " + t(`assistant.${e.delivery}`)}
              {e.review && e.review !== "rules" && " · " + t(`assistant.${e.review}`)}
            </p>
            <p className="break-words font-medium">{e.subject}</p>
            {view === "later" && e.remindAt && (
              <p className={muted}>
                {t("assistant.scheduled")} · {new Date(e.remindAt).toLocaleString()}
              </p>
            )}
            <p>
              {t(`assistant.${e.decision}`)}
              {e.via === "model" ? " · " + e.reason : ""}
            </p>
            <p className="whitespace-pre-wrap break-words">{e.suggestion}</p>
            <div className={row}>
              {e.runId && (
                <Button size="sm" onClick={() => run(e.runId!)}>
                  {t("assistant.run")}
                </Button>
              )}
              {target && (
                <Button size="sm" variant="secondary" onClick={() => open(target)}>
                  {t("assistant.open")}
                </Button>
              )}
              {draft && e.suggestion && !e.read && e.via !== "pending" && e.kind !== "approval" && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => draft(e.suggestion, target, e.projectId)}
                >
                  {t(target ? "assistant.draftThread" : "assistant.draftNew")}
                </Button>
              )}
              {report.policy.enabled &&
                (view === "later" ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      void perform(() => api.snooze({ ...scope, id: e.id, minutes: 0 }))
                    }
                  >
                    {t("assistant.returnNow")}
                  </Button>
                ) : (
                  options.length > 0 && (
                    <select
                      value=""
                      className="rounded border border-border bg-background p-1 text-xs"
                      aria-label={t("assistant.snooze")}
                      onChange={(event) => {
                        const minutes = options.find((n) => String(n) === event.target.value);
                        if (minutes)
                          void perform(() => api.snooze({ ...scope, id: e.id, minutes }));
                      }}
                    >
                      <option value="" disabled>
                        {t("assistant.snooze")}
                      </option>
                      {options.map((m) => (
                        <option key={m} value={m}>
                          {t(
                            m === 15
                              ? "assistant.soon"
                              : m === 60
                                ? "assistant.hour"
                                : "assistant.hours",
                          )}
                        </option>
                      ))}
                    </select>
                  )
                ))}
              {!e.read && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void perform(async () => {
                      await api.dismiss({ ...scope, id: e.id });
                      return api.report(scope);
                    })
                  }
                >
                  {t("assistant.dismiss")}
                </Button>
              )}
            </div>
          </article>
        );
      })}
    </>
  );
}
