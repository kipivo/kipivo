import { Button } from "@kipivo/ui/web";
import { botField } from "./bot-settings";

import { scopeOf as scope } from "./bot-panel";
import { destinations } from "./job-destinations";
import type { JobFormState } from "./use-job-form";

export function JobPlanning({
  t,
  lines,
  setLines,
  serial,
  setSerial,
  preview,
  setSteps,
  targets,
  workerIds,
  workers,
  reviewer,
  setReviewer,
  bots,
  assigned,
  plan,
  title,
  doneWhen,
  setConfirm,
  confirm,
  bot,
  planFolder,
  setPlanFolder,
  suggest,
  threadId,
  parallelism,
  review,
  suggestError,
}: NonNullable<JobFormState["planning"]>) {
  return (
    <>
      <label className="block">
        {t("jobs.lines")}
        <textarea
          className={botField}
          rows={4}
          maxLength={16000}
          value={lines}
          onChange={(e) => setLines(e.target.value)}
        />
      </label>
      <div className="flex items-center gap-3">
        <label>
          <input type="checkbox" checked={serial} onChange={(e) => setSerial(e.target.checked)} />{" "}
          {t("jobs.serial")}
        </label>
        <Button
          type="button"
          disabled={!preview.length || preview.length > 24}
          variant="secondary"
          onClick={() => setSteps(preview)}
        >
          {t("jobs.split")} ({preview.length}/24)
        </Button>
      </div>
      {!!targets.length && (
        <details className="space-y-2 rounded-lg border border-border p-3">
          <summary className="cursor-pointer">{t("assistant.ops.assign")}</summary>
          <p className="text-xs text-muted-foreground">{t("assistant.ops.assignHelp")}</p>
          {targets.map((w) => (
            <label className="block break-all" key={w.key}>
              <input
                type="checkbox"
                checked={workerIds.includes(w.key)}
                onChange={(e) =>
                  workers(
                    e.target.checked ? [...workerIds, w.key] : workerIds.filter((k) => k !== w.key),
                  )
                }
              />{" "}
              {w.name}
            </label>
          ))}
          <label>
            {t("assistant.ops.reviewer")}
            <select
              className={botField}
              value={reviewer}
              onChange={(e) => setReviewer(e.target.value)}
            >
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} · {b.modelProfile}
                </option>
              ))}
            </select>
          </label>
          <Button type="button" disabled={!assigned.length} onClick={() => setSteps(assigned)}>
            {t("assistant.ops.assign")}
          </Button>
        </details>
      )}
      {!lines.trim() && (
        <div className="flex flex-wrap gap-2">
          {plan && (
            <Button
              type="button"
              disabled={!title.trim() || !doneWhen.trim()}
              onClick={() => setConfirm(confirm === "plan" ? undefined : "plan")}
            >
              {t("jobs.plan")}
            </Button>
          )}
          <Button
            type="button"
            disabled={!title.trim() || !doneWhen.trim()}
            variant="ghost"
            onClick={() => setConfirm(confirm === "suggest" ? undefined : "suggest")}
          >
            {t("jobs.suggest")}
          </Button>
        </div>
      )}
      {confirm && !lines.trim() && (
        <div className="space-y-2 rounded-md border border-border p-3">
          <p>
            {t(confirm === "plan" ? "jobs.planInfo" : "jobs.send")} · {bot.modelProfile}
          </p>
          {confirm === "plan" && (
            <label className="block">
              {t("jobs.planTarget")}
              <select
                className={botField}
                value={planFolder}
                onChange={(e) => setPlanFolder(e.target.value)}
              >
                <option value="">{t("jobs.review")}</option>
                {destinations(bot).map((p) => (
                  <option value={p.id} key={p.id}>
                    {t("jobs.run")} · {p.rootPath}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Button
            type="button"
            size="sm"
            disabled={!title.trim() || !doneWhen.trim()}
            onClick={(e) => {
              if (!e.currentTarget.form?.reportValidity()) return;
              if (confirm === "suggest") void suggest();
              else
                plan?.({
                  ...scope(bot),
                  threadId,
                  title,
                  doneWhen,
                  modelProfile: bot.modelProfile,
                  projectId: planFolder || undefined,
                  parallelism,
                  reviewAt: review ? new Date(review).toISOString() : null,
                  confirm: true,
                  requestId: crypto.randomUUID(),
                });
            }}
          >
            {t("jobs.confirm")}
          </Button>
        </div>
      )}
      {suggestError && <p role="alert">{t("jobs.error")}</p>}
    </>
  );
}
