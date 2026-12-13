import { Button } from "@kipivo/ui/web";
import { splitJobDraft } from "../../lib/bot-job-draft";
import { botField } from "./bot-settings";

import { scopeOf as scope } from "./bot-panel";
import { JobPlanning } from "./job-planning";
import { JobSteps } from "./job-steps";

import { useJobForm } from "./use-job-form";
export function JobForm(props: Parameters<typeof useJobForm>[0]) {
  const state = useJobForm(props);
  const {
    steps,
    busy,
    suggesting,
    editing,
    template,
    reviewing,
    setReviewing,
    save,
    bot,
    threadId,
    title,
    doneWhen,
    reviewChanged,
    review,
    parallelism,
    t,
    setTitle,
    setDone,
    setReview,
    setReviewChanged,
    setParallelism,
    locked,
    setSteps,
    serial,
    cancel,
    planning,
    stepEditor,
  } = state;
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!steps.length || busy || suggesting) return;
        if ((editing || template) && !reviewing) {
          setReviewing(true);
          return;
        }
        save({
          ...scope(bot),
          threadId,
          title,
          doneWhen,
          reviewAt:
            editing && !reviewChanged
              ? editing.reviewAt
              : review
                ? new Date(review).toISOString()
                : null,
          parallelism,
          steps,
        });
      }}
    >
      <fieldset className="min-w-0 space-y-4" disabled={suggesting || busy || reviewing}>
        {editing && <p className="text-muted-foreground">{t("jobs.revisionInfo")}</p>}
        <label className="block">
          {t("jobs.goal")}
          <input
            className={botField}
            required
            readOnly={!!editing}
            value={title}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="block">
          {t("jobs.doneWhen")}
          <textarea
            className={botField}
            required
            maxLength={1500}
            readOnly={!!editing}
            value={doneWhen}
            onChange={(e) => setDone(e.target.value)}
          />
        </label>
        <div className="grid gap-2 sm:grid-cols-2">
          {!template && (
            <label>
              {t("jobs.reviewAt")}
              <input
                className={botField}
                type="datetime-local"
                value={review}
                onChange={(e) => {
                  setReview(e.target.value);
                  setReviewChanged(true);
                }}
              />
            </label>
          )}
          <label>
            {t("jobs.parallelism")}
            <input
              className={botField}
              required
              type="number"
              min={1}
              max={4}
              value={parallelism || ""}
              onChange={(e) => setParallelism(Number(e.target.value))}
            />
          </label>
        </div>
        {!!locked.length && (
          <div className="rounded-lg bg-muted p-3 text-xs">
            <strong>{t("jobs.locked")}</strong>
            {locked.map((s) => (
              <p key={s.id}>
                {s.id} · {s.botName} · {t(`jobs.status.${s.status}`)}
              </p>
            ))}
          </div>
        )}
        {!editing && !steps.length && <JobPlanning {...planning} />}
        <JobSteps {...stepEditor} />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={steps.length + locked.length >= 24}
            variant="secondary"
            onClick={() => {
              let n = 1;
              while ([...steps, ...locked].some((s) => s.id === "s" + n)) n++;
              const id = "s" + n;
              setSteps([
                ...steps,
                {
                  ...splitJobDraft("step", bot, false)[0]!,
                  id,
                  prompt: "",
                  dependsOn: serial && steps.length ? [steps.at(-1)!.id] : [],
                },
              ]);
            }}
          >
            {t("jobs.add")}
          </Button>
          <Button disabled={!steps.length || busy} type="submit">
            {t(template ? "assistant.ops.save" : editing ? "jobs.saveRevision" : "jobs.preview")}
          </Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={cancel}>
            {t("jobs.dismiss")}
          </Button>
        </div>
      </fieldset>
      {reviewing && (
        <div className="sticky bottom-0 space-y-2 rounded-lg border border-border bg-card p-3">
          <p>
            {t(template ? "assistant.ops.confirmTemplate" : "jobs.reviewChanges")} · {steps.length}
          </p>
          <Button type="submit" disabled={busy}>
            {t("jobs.confirm")}
          </Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setReviewing(false)}>
            {t("jobs.dismiss")}
          </Button>
        </div>
      )}
    </form>
  );
}
