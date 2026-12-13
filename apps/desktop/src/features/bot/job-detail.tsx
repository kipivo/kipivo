import { JobReport } from "./bot-job-board";
import { canReviseJob, type CoreRpcClient } from "@kipivo/client";
import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import type { BotJob, BotJobAction } from "@kipivo/protocol/domain";
import { Button } from "@kipivo/ui/web";
import { useState } from "react";
import { botField } from "./bot-settings";

import type { BotJobsProps as Props } from "./bot-jobs";

type Action = BotJobAction["action"];
export function JobDetail({
  rpc,
  job,
  edit,
  submit,
  onRun,
  onOpen,
  busy,
}: {
  rpc: CoreRpcClient;
  job: BotJob;
  edit: () => void;
  submit: (input: BotJobAction) => void;
  busy: boolean;
} & Pick<Props, "onRun" | "onOpen">) {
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
      <Results rpc={rpc} job={job} key={job.version} />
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
          {s.includeChecks && <p className="text-xs">{t("assistant.ops.share")}</p>}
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

function Results({ rpc, job }: { rpc: CoreRpcClient; job: BotJob }) {
  const t = useTranslations();
  const [rows, setRows] = useState<Awaited<ReturnType<CoreRpcClient["assistant"]["results"]>>>();
  const [failed, fail] = useState(false);
  if (!job.steps.some((s) => s.turnId)) return null;
  return (
    <details
      className="space-y-2 rounded-lg border border-border p-3"
      onToggle={(e) => {
        if (!e.currentTarget.open) return;
        fail(false);
        void rpc.assistant
          .results({ workspaceId: job.workspaceId, botId: job.botId, id: job.id })
          .then(setRows, () => fail(true));
      }}
    >
      <summary className="cursor-pointer">{t("assistant.ops.results")}</summary>
      <p className="text-xs text-muted-foreground">{t("assistant.ops.local")}</p>
      {failed && <p role="alert">{t("assistant.error")}</p>}
      {rows &&
        job.steps.map((s) => (
          <div key={s.id}>
            <strong>
              {s.id} · {s.botName} · {t(`jobs.status.${s.status}`)}
            </strong>
            <p className="whitespace-pre-wrap break-words">
              {rows.find((r) => r.id === s.id)?.summary || "—"}
            </p>
          </div>
        ))}
    </details>
  );
}
