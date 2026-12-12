import { JobBoard, JobReport } from "./bot-job-board";
import { canReviseJob, editableJobStep, type CoreRpcClient } from "@kipivo/client";
import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import type {
  Bot,
  BotJob,
  BotJobAction,
  BotJobInput,
  BotJobPlan,
  BotJobStepInput,
} from "@kipivo/protocol/domain";
import { Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";
import { splitJobDraft } from "../lib/bot-job-draft";
import { botField } from "./bot-settings";

type Props = {
  initialJobId?: string;
  rpc: CoreRpcClient;
  bot: Bot;
  threadId?: string;
  onRun: (id: string) => void;
  onOpen: (botId: string, threadId: string) => void;
};
type Action = BotJobAction["action"];
const scope = (bot: Bot) => ({ workspaceId: bot.workspaceId, botId: bot.id });
function destinations(bot?: Bot) {
  return bot && bot.environment !== "remote"
    ? bot.folders.filter((f) => f.workspaceId === bot.workspaceId && f.access === "write")
    : [];
}
function JobForm({
  rpc,
  bot,
  bots,
  threadId,
  save,
  plan,
  editing,
  busy,
  cancel,
}: {
  rpc: CoreRpcClient;
  bot: Bot;
  bots: Bot[];
  threadId?: string;
  save: (draft: BotJobInput) => void;
  plan: (request: BotJobPlan) => void;
  editing?: BotJob;
  busy: boolean;
  cancel: () => void;
}) {
  const t = useTranslations();
  const locked = editing?.steps.filter((s) => !editableJobStep(s)) ?? [];
  const [title, setTitle] = useState(editing?.title ?? "");
  const [doneWhen, setDone] = useState(editing?.doneWhen ?? "");
  const [reviewChanged, setReviewChanged] = useState(false);
  const [review, setReview] = useState(() => {
    if (!editing?.reviewAt) return "";
    const d = new Date(editing.reviewAt);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [parallelism, setParallelism] = useState(editing?.parallelism ?? 2);
  const [planFolder, setPlanFolder] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [lines, setLines] = useState("");
  const [suggesting, setSuggesting] = useState(false);
  const [confirm, setConfirm] = useState<"plan" | "suggest">();
  const [suggestError, setSuggestError] = useState(false);
  async function suggest() {
    setSuggesting(true);
    setSuggestError(false);
    try {
      const proposal = await rpc.botJobs.suggest({
        ...scope(bot),
        title,
        doneWhen,
        modelProfile: bot.modelProfile,
        confirm: true,
        requestId: crypto.randomUUID(),
      });
      setSteps(proposal.steps);
      setConfirm(undefined);
    } catch {
      setSuggestError(true);
    } finally {
      setSuggesting(false);
    }
  }
  const [serial, setSerial] = useState(true);
  const [steps, setSteps] = useState<BotJobStepInput[]>(
    () =>
      editing?.steps
        .filter(editableJobStep)
        .map(({ id, kind, botId, projectId, prompt, dependsOn }) => ({
          id,
          kind,
          botId,
          projectId,
          prompt,
          dependsOn,
        })) ?? [],
  );
  const preview = splitJobDraft(lines, bot, serial);
  function patch(id: string, fields: Partial<BotJobStepInput>) {
    setSteps((prev) => prev.map((step) => (step.id === id ? { ...step, ...fields } : step)));
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!steps.length || busy || suggesting) return;
        if (editing && !reviewing) {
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
        {!editing && !steps.length && (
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
                <input
                  type="checkbox"
                  checked={serial}
                  onChange={(e) => setSerial(e.target.checked)}
                />{" "}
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
            {!lines.trim() && (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={!title.trim() || !doneWhen.trim()}
                  onClick={() => setConfirm(confirm === "plan" ? undefined : "plan")}
                >
                  {t("jobs.plan")}
                </Button>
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
                      plan({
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
        )}
        {steps.map((step, index) => {
          const target = bots.find((b) => b.id === step.botId);
          const folders = destinations(target);
          return (
            <fieldset className="space-y-2 rounded-lg border border-border p-3" key={step.id}>
              <legend className="px-1 font-medium">{step.id}</legend>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label={t("jobs.target")}
                  className={botField + " min-w-0 flex-1"}
                  required
                  value={step.botId}
                  onChange={(e) => {
                    const next = bots.find((b) => b.id === e.target.value);
                    patch(step.id, {
                      botId: e.target.value,
                      projectId: step.kind === "run" ? destinations(next)[0]?.id : undefined,
                    });
                  }}
                >
                  {bots.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} · {b.modelProfile} · {b.id.slice(-6)}
                    </option>
                  ))}
                </select>
                <select
                  className={botField + " min-w-0 flex-1"}
                  aria-label={t("jobs.instruction")}
                  value={step.kind}
                  onChange={(e) =>
                    patch(step.id, {
                      kind: e.target.value === "review" ? "review" : "run",
                      projectId: e.target.value === "run" ? folders[0]?.id : undefined,
                    })
                  }
                >
                  <option value="run">{t("jobs.run")}</option>
                  <option value="review">{t("jobs.review")}</option>
                </select>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  aria-label={t("jobs.remove")}
                  onClick={() =>
                    setSteps((prev) =>
                      prev
                        .filter((s) => s.id !== step.id)
                        .map((s) => ({
                          ...s,
                          dependsOn: s.dependsOn.filter((id) => id !== step.id),
                        })),
                    )
                  }
                >
                  ×
                </Button>
              </div>
              {step.kind === "run" ? (
                <select
                  className={botField}
                  required
                  aria-label={t("jobs.project")}
                  value={step.projectId ?? ""}
                  onChange={(e) => patch(step.id, { projectId: e.target.value })}
                >
                  <option value="">
                    {folders.length ? t("jobs.project") : t("jobs.unavailable")}
                  </option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.rootPath}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-xs text-muted-foreground">{t("jobs.reviewHelp")}</p>
              )}
              <textarea
                className={botField}
                rows={3}
                required
                maxLength={7000}
                placeholder={t("jobs.instruction")}
                aria-label={t("jobs.instruction")}
                value={step.prompt}
                onChange={(e) => patch(step.id, { prompt: e.target.value })}
              />
              {(index > 0 || locked.length > 0 || (editing && steps.length > 1)) && (
                <div className="flex flex-wrap gap-2">
                  {t("jobs.dependencies")}
                  {[
                    ...locked,
                    ...(editing ? steps.filter((s) => s.id !== step.id) : steps.slice(0, index)),
                  ].map((other) => (
                    <label key={other.id}>
                      <input
                        type="checkbox"
                        checked={step.dependsOn.includes(other.id)}
                        onChange={(e) =>
                          patch(step.id, {
                            dependsOn: e.target.checked
                              ? [...step.dependsOn, other.id]
                              : step.dependsOn.filter((id) => id !== other.id),
                          })
                        }
                      />{" "}
                      {other.id}
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
          );
        })}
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
            {t(editing ? "jobs.saveRevision" : "jobs.preview")}
          </Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={cancel}>
            {t("jobs.dismiss")}
          </Button>
        </div>
      </fieldset>
      {reviewing && (
        <div className="sticky bottom-0 space-y-2 rounded-lg border border-border bg-card p-3">
          <p>
            {t("jobs.reviewChanges")} · {steps.length}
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

function JobDetail({
  job,
  edit,
  submit,
  onRun,
  onOpen,
  busy,
}: { job: BotJob; edit: () => void; submit: (input: BotJobAction) => void; busy: boolean } & Pick<
  Props,
  "onRun" | "onOpen"
>) {
  const t = useTranslations();
  const { locale } = useLocale();
  const [pending, setPending] = useState<{ action: Action; stepId?: string; version: number }>();
  const [note, setNote] = useState("");
  const active = pending?.version === job.version ? pending : undefined;
  const needsNote = active?.action === "accept" || active?.action === "complete";
  const date = (value: string) => new Date(value).toLocaleString(locale);
  function confirm(action: Action, stepId?: string) {
    submit({
      workspaceId: job.workspaceId,
      botId: job.botId,
      id: job.id,
      version: job.version,
      action,
      stepId,
      confirmDigest: job.digest,
      note: note.trim() || undefined,
    });
    setPending(undefined);
    setNote("");
  }
  function button(action: Action, stepId?: string) {
    return (
      <Button
        size="sm"
        disabled={busy}
        variant={action === "start" || action === "complete" ? "primary" : "secondary"}
        onClick={() => {
          if (action === "pause" || action === "refresh") confirm(action, stepId);
          else {
            setPending({ action, stepId, version: job.version });
            setNote("");
          }
        }}
      >
        {t(`jobs.${action}`)}
      </Button>
    );
  }
  const final = job.status === "completed" || job.status === "cancelled";
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap justify-between gap-1">
        <h3 className="font-semibold">{job.title}</h3>
        <span>{t(`jobs.status.${job.status}`)}</span>
      </div>
      <p className="whitespace-pre-wrap">
        {t("jobs.doneWhen")} · {job.doneWhen}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("jobs.parallelism")} · {job.parallelism}
        {job.reviewAt && ` · ${t("jobs.reviewAt")} · ${date(job.reviewAt)}`}
      </p>
      <JobReport job={job} />
      {canReviseJob(job) && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={edit}>
          {t("jobs.revise")}
        </Button>
      )}
      {job.steps.map((s) => (
        <article
          tabIndex={-1}
          id={"goal-step-" + s.id}
          className="space-y-2 rounded-lg border border-border p-3"
          key={s.id}
        >
          <div className="flex flex-wrap justify-between gap-1">
            <strong>
              {s.id} · {s.botName} · {t(`jobs.${s.kind}`)}
            </strong>
            <span>{t(`jobs.status.${s.status}`)}</span>
          </div>
          <p className="break-all text-xs text-muted-foreground">
            {s.botId} · {s.modelProfile} · {s.modelId} · {s.endpoint ?? s.provider}
            {s.folder && ` · ${s.environment} · ${s.folder}`}
          </p>
          {!!s.dependsOn.length && (
            <p className="text-xs">
              {t("jobs.dependencies")} · {s.dependsOn.join(", ")}
            </p>
          )}
          <p className="whitespace-pre-wrap break-words">{s.prompt}</p>
          {s.reason && <p>{t(`jobs.reason.${s.reason}`)}</p>}
          {s.kind === "review" && s.status === "review_ready" && <p>{t("jobs.pendingReview")}</p>}
          {s.retryBlocked && (s.status === "failed" || s.status === "uncertain") && (
            <p>{t("jobs.blockedRetry")}</p>
          )}
          {s.check && (
            <span>
              {t("jobs.check")} · {t(`status.${s.check}`)}{" "}
            </span>
          )}
          {s.merged && <span>{t("jobs.merged")}</span>}
          <div className="flex flex-wrap gap-2">
            {s.threadId && (
              <Button variant="secondary" size="sm" onClick={() => onOpen(s.botId, s.threadId!)}>
                {t("jobs.view")}
              </Button>
            )}
            {s.runId && s.botId === job.botId && (
              <Button variant="ghost" size="sm" onClick={() => onRun(s.runId!)}>
                {s.runId}
              </Button>
            )}
            {job.status === "blocked" &&
              s.status === "failed" &&
              !s.retryBlocked &&
              s.attempts.length < 3 &&
              button("retry", s.id)}
            {job.status === "blocked" &&
              ["failed", "uncertain", "review_ready"].includes(s.status) &&
              button("accept", s.id)}
          </div>
          {!!s.attempts.length && (
            <details>
              <summary>
                {t("jobs.attempts")} · {s.attempts.length}
              </summary>
              {s.attempts.map((a) => (
                <p key={a.at}>
                  {date(a.at)} · {a.runId ?? a.threadId}
                </p>
              ))}
            </details>
          )}
        </article>
      ))}
      {!final && (
        <div className="flex flex-wrap gap-2">
          {job.status === "draft" && button("start")}
          {["active", "blocked", "verifying"].includes(job.status) && button("pause")}
          {job.status === "paused" && !!job.digest && button("resume")}
          {["draft", "paused", "blocked"].includes(job.status) && button("refresh")}
          {job.status === "verifying" && button("complete")}
          {button("cancel")}
        </div>
      )}
      {active && (
        <div className="sticky bottom-0 space-y-2 rounded-lg border border-border bg-card p-3 shadow-md">
          <strong>
            {active.stepId} {t(`jobs.${active.action}`)}
          </strong>
          <p>{t("jobs.warning")}</p>
          {needsNote && (
            <textarea
              className={botField}
              maxLength={1000}
              value={note}
              placeholder={t("jobs.note")}
              aria-label={t("jobs.note")}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy || (needsNote && !note.trim())}
              onClick={() => confirm(active.action, active.stepId)}
            >
              {t("jobs.confirm")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPending(undefined)}>
              {t("jobs.dismiss")}
            </Button>
          </div>
        </div>
      )}
      <details open>
        <summary className="cursor-pointer font-semibold">{t("jobs.events")}</summary>
        {[...job.events].reverse().map((e, i) => (
          <p className="text-xs text-muted-foreground" key={i}>
            {date(e.at)} · {e.stepId} {t(`jobs.status.${e.state}`)}
          </p>
        ))}
        {job.notes.map((n) => (
          <p key={n.at}>
            {n.stepId} · {n.note}
          </p>
        ))}
      </details>
    </section>
  );
}

export function BotJobsPane({ rpc, bot, threadId, onRun, onOpen, initialJobId }: Props) {
  const t = useTranslations();
  const [jobs, setJobs] = useState<BotJob[]>([]);
  const [bots, setBots] = useState<Bot[]>([]);
  const [selected, setSelected] = useState<string | undefined>(initialJobId);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<BotJob>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const job = jobs.find((j) => j.id === selected);
  useEffect(() => {
    let live = true,
      loading = false;
    async function refresh() {
      if (loading) return;
      loading = true;
      try {
        const [all, items] = await Promise.all([rpc.bots.list({}), rpc.botJobs.list(scope(bot))]);
        if (live) {
          setJobs(items);
          setBots(all.filter((b) => !b.disabled));
        }
      } catch {
        if (live) setError(true);
      } finally {
        loading = false;
      }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [bot, rpc, revision]);
  async function submit(operation: Promise<BotJob>) {
    setBusy(true);
    setError(false);
    try {
      const updated = await operation;
      setJobs((prev) => [updated, ...prev.filter((j) => j.id !== updated.id)]);
      setCreating(false);
      setEditing(undefined);
      setSelected(updated.id);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
      setRevision((n) => n + 1);
    }
  }
  return (
    <section
      className={
        "mx-auto w-full space-y-4 overflow-auto p-6 text-sm " +
        (creating || job ? "max-w-2xl" : "max-w-6xl")
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">
          {t(creating || job ? "jobs.title" : "jobs.board")} · {bot.name}
        </h2>
        {creating || job ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setSelected(editing?.id);
              setCreating(false);
              setEditing(undefined);
            }}
          >
            {t("jobs.back")}
          </Button>
        ) : (
          <Button size="sm" disabled={!bots.length} onClick={() => setCreating(true)}>
            {t("jobs.new")}
          </Button>
        )}
      </div>
      <p className="text-muted-foreground">{t("jobs.intro")}</p>
      {error && <p role="alert">{t("jobs.error")}</p>}
      {creating ? (
        editing && editing.version !== job?.version ? (
          <p role="alert">{t("jobs.stale")}</p>
        ) : (
          <JobForm
            editing={editing}
            plan={(request) => void submit(rpc.botJobs.plan(request))}
            rpc={rpc}
            bots={bots}
            bot={bot}
            threadId={threadId}
            busy={busy}
            cancel={() => {
              setCreating(false);
              setEditing(undefined);
            }}
            save={(draft) =>
              void submit(
                editing
                  ? rpc.botJobs.revise({
                      ...scope(bot),
                      id: editing.id,
                      version: editing.version,
                      confirmDigest: editing.digest,
                      steps: draft.steps,
                      parallelism: draft.parallelism,
                      reviewAt: draft.reviewAt,
                    })
                  : rpc.botJobs.create(draft),
              )
            }
          />
        )
      ) : job ? (
        <JobDetail
          key={job.id}
          job={job}
          edit={() => {
            setEditing(job);
            setCreating(true);
            setError(false);
          }}
          onRun={onRun}
          onOpen={onOpen}
          busy={busy}
          submit={(input) => void submit(rpc.botJobs.act(input))}
        />
      ) : (
        <JobBoard jobs={jobs} open={setSelected} />
      )}
    </section>
  );
}
