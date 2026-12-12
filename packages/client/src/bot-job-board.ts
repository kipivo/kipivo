import type { BotJob, BotJobStep } from "@kipivo/protocol/domain";

export const jobLanes = ["planned", "working", "attention", "finished"] as const;
export type JobLane = (typeof jobLanes)[number];
export type JobNext =
  | "start"
  | "resume"
  | "approval"
  | "review"
  | "investigate"
  | "verify"
  | "dispatch"
  | "monitor"
  | "closed";

export function editableJobStep(step: BotJobStep) {
  return step.status === "queued" && !step.requestId && !step.attempts.length;
}

export function canReviseJob(job: BotJob) {
  return (
    (job.status === "draft" || job.status === "paused") &&
    !job.steps.some((s) => ["dispatching", "running", "awaiting_approval"].includes(s.status))
  );
}

// Derived presentation only. Dispatch, approval and acceptance stay in Core.
export function jobReport(job: BotJob, now: number) {
  const finished = job.status === "completed" || job.status === "cancelled";
  const due = !finished && !!job.reviewAt && Date.parse(job.reviewAt) <= now;
  const done = new Set(
    job.steps.filter((s) => s.status === "succeeded" || s.status === "accepted").map((s) => s.id),
  );
  const revisable = canReviseJob(job);
  const steps = job.steps.map((s) => ({
    id: s.id,
    botId: s.botId,
    botName: s.botName,
    kind: s.kind,
    status: s.status,
    reason: s.reason,
    check: s.check,
    merged: s.merged,
    waitingFor: s.dependsOn.filter((id) => !done.has(id)),
    runId: s.runId,
    threadId: s.threadId,
    editable: revisable && editableJobStep(s),
  }));
  const pending = steps.filter((s) => s.status === "awaiting_approval");
  const issues = steps.filter((s) => s.status === "failed" || s.status === "uncertain");
  const reviews = steps.filter((s) => s.status === "review_ready");
  const active = steps.filter((s) => s.status === "running" || s.status === "dispatching");
  const ready = steps.filter((s) => s.status === "queued" && !s.waitingFor.length);
  function nextAction(): JobNext {
    if (finished) return "closed";
    if (pending.length) return "approval";
    if (issues.length) return "investigate";
    if (job.status === "paused") return "resume";
    if (reviews.length) return "review";
    if (job.status === "draft") return "start";
    if (job.status === "verifying") return "verify";
    return active.length ? "monitor" : "dispatch";
  }
  const focus = finished
    ? undefined
    : (pending[0] ?? issues[0] ?? reviews[0] ?? active[0] ?? ready[0])?.id;
  const lane: JobLane = finished
    ? "finished"
    : due ||
        pending.length ||
        reviews.length ||
        issues.length ||
        ["blocked", "verifying"].includes(job.status)
      ? "attention"
      : job.status === "active"
        ? "working"
        : "planned";
  return {
    id: job.id,
    title: job.title,
    version: job.version,
    updatedAt: job.updatedAt,
    reviewAt: job.reviewAt,
    due,
    status: job.status,
    lane,
    next: nextAction(),
    focus,
    completed: done.size,
    total: steps.length,
    percent: Math.floor((100 * done.size) / steps.length),
    awaitingApproval: pending.length,
    awaitingReview: reviews.length,
    issues: issues.length,
    running: active.length,
    ready: ready.map((s) => s.id),
    steps,
  };
}

export function jobBoard(jobs: readonly BotJob[], now: number) {
  const reports = jobs.map((job) => jobReport(job, now));
  return jobLanes.map((lane) => ({
    lane,
    jobs: reports
      .filter((item) => item.lane === lane)
      .sort(
        (a, b) =>
          Number(b.due) - Number(a.due) ||
          b.awaitingApproval - a.awaitingApproval ||
          b.updatedAt.localeCompare(a.updatedAt),
      )
      .map(({ steps, ...summary }) => ({
        ...summary,
        assignees: [...new Set(steps.map((s) => s.botName))],
      })),
  }));
}
