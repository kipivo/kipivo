import { BotChatRequests } from "./bot-chat-requests.js";
import { randomUUID } from "node:crypto";
import { jobPolicy } from "@kipivo/core";
import type { BotJob, BotJobStep } from "@kipivo/protocol/domain";
import { requireState, scopeOf, type BotJobState, type BotJobOptions } from "./bot-job-state.js";

const { activeStep, done, failed } = jobPolicy;

export class BotJobExecution {
  private readonly jobs;
  readonly requests: BotChatRequests;
  private readonly dispatches = new Set<Promise<void>>();
  private readonly inFlight = new Set<string>();
  private closed = false;
  private wakeQueued = false;
  private readonly unsubscribe: () => void;
  constructor(
    private readonly options: BotJobOptions,
    private readonly state: BotJobState,
  ) {
    this.jobs = options.storage.botJobs;
    this.requests = new BotChatRequests(options.botService);
    this.unsubscribe = options.engine.onWorkspaceEvent((event) => {
      if (this.closed || this.wakeQueued || !["run", "approval"].includes(event.entityType)) return;
      this.wakeQueued = true;
      // Observe committed state, outside engine callbacks and potential nested dispatch.
      queueMicrotask(() => {
        this.wakeQueued = false;
        if (this.closed) return;
        try {
          this.tick(options.nowMs());
        } catch {
          /* A durable claim can be reconciled on the next heartbeat. */
        }
      });
    });
  }
  private get db() {
    return this.options.storage;
  }
  private get now() {
    return new Date(this.options.nowMs()).toISOString();
  }

  get isClosed() {
    return this.closed;
  }
  cancelRuns(job: BotJob) {
    for (const step of job.steps) {
      if (!step.runId || step.status !== "cancelled") continue;
      const run = this.db.runs.get(step.runId);
      if (
        !run ||
        run.workspaceId !== step.workspaceId ||
        run.projectId !== step.projectId ||
        !["running", "awaiting_approval", "queued", "dispatching"].includes(run.status)
      )
        continue;
      this.options.engine.executeCommand({
        v: 1,
        workspaceId: step.workspaceId,
        deviceId: step.botId,
        clientKind: "local",
        commandId: "cancel_job_" + run.id,
        issuedAt: this.now,
        expiresAt: new Date(this.options.nowMs() + 60_000).toISOString(),
        nonce: randomUUID(),
        expectedVersion: run.version,
        body: { type: "run.cancel", runId: run.id },
      });
    }
    void this.options.engine.flushOutbox().catch(() => {});
  }
  private synchronize(job: BotJob, s: BotJobStep) {
    if (
      !activeStep(s) &&
      s.status !== "succeeded" &&
      !(s.status === "failed" && s.reason === "check_failed")
    )
      return;
    if (s.requestId && this.inFlight.has(s.requestId)) return;
    const before = JSON.stringify(s);
    const target = this.db.bots.get(s.workspaceId, s.botId);
    const turn = target && s.requestId && this.db.bots.find(target, "request_id", s.requestId);
    if (turn) {
      s.turnId = turn.id;
      s.threadId = turn.threadId;
      if (turn.runId && s.kind === "run") s.runId = turn.runId;
    }
    const run = s.runId ? this.db.runs.get(s.runId) : undefined;
    if (s.kind === "review" && turn) {
      s.status = "review_ready";
    } else if (!run || run.workspaceId !== s.workspaceId || run.projectId !== s.projectId) {
      s.status = "uncertain";
      s.reason = "unknown";
      s.retryBlocked = true;
    } else {
      s.check = run.lastCheck?.status;
      s.merged = run.status === "merged";
      const approvals = this.db.approvals
        .list(s.workspaceId)
        .filter((a) => a.runId === run.id && a.executionId === run.executionId);
      const rejected = approvals.some((a) => a.status === "denied" || a.status === "expired");
      s.retryBlocked = !!run.retryBlocked || approvals.length > 0;
      if (rejected && ["failed", "cancelled", "succeeded", "merged"].includes(run.status)) {
        s.status = "failed";
        s.reason = "rejected";
      } else if (run.status === "unknown" || run.status === "interrupted") {
        s.status = "uncertain";
        s.reason = "interrupted";
        s.retryBlocked = true;
      } else if (run.status === "failed" || run.status === "cancelled") {
        s.status = "failed";
        s.reason = run.status === "failed" ? "run_failed" : "run_cancelled";
      } else if (run.status === "succeeded" || s.merged) {
        if (s.check === "failed") {
          s.status = "failed";
          s.reason = "check_failed";
          s.retryBlocked = true;
        } else {
          s.status = s.check === "running" ? "running" : "succeeded";
          s.reason = null;
        }
      } else s.status = run.status === "awaiting_approval" ? "awaiting_approval" : "running";
    }
    if (before !== JSON.stringify(s)) this.state.event(job, s.status, s.id);
  }
  private monitor(id: string) {
    return this.db.runInTransaction(() => {
      const job = this.jobs.get(id);
      if (!job || job.status === "completed" || job.status === "cancelled") return;
      const before = job.events.length;
      for (const s of job.steps) this.synchronize(job, s);
      if (job.status !== "paused") {
        if (
          job.reviewAt &&
          Date.parse(job.reviewAt) <= this.options.nowMs() &&
          job.events.findLastIndex((e) => e.state === "review_due") <=
            job.events.findLastIndex((e) => e.state === "replanned")
        )
          this.state.event(job, "review_due");
        if (job.steps.every(done)) this.state.transition(job, "verifying");
        else if (job.steps.some(failed)) this.state.transition(job, "blocked");
        else this.state.transition(job, "active");
      }
      if (before !== job.events.length) this.state.save(job);
      return job;
    });
  }
  // Claim before dispatch. A restart reconciles by request/turn ID, never by resending.
  private claim(job: BotJob, s: BotJobStep) {
    return this.db.runInTransaction(() => {
      try {
        this.state.owner(job, job.threadId);
        requireState(this.state.match(s));
      } catch {
        s.reason = "target_changed";
        this.state.transition(job, "paused");
        this.state.save(job);
        return false;
      }
      s.requestId = randomUUID();
      s.status = "dispatching";
      s.reason = null;
      if (s.kind === "run") {
        s.turnId = randomUUID();
        s.threadId = randomUUID();
        this.db.bots.append({
          initiatedBy: "job",
          ...scopeOf(s),
          id: s.turnId,
          requestId: s.requestId,
          threadId: s.threadId,
          projectIds: [s.projectId!],
          question: s.prompt,
          answer: "User-confirmed delegated task",
          references: [],
          runId: null,
          createdAt: this.now,
        });
      }
      this.state.event(job, "dispatching", s.id);
      this.state.save(job);
      return true;
    });
  }
  private reviewQuestion(id: string, s: BotJobStep) {
    if (!s.includeChecks) return s.prompt;
    // Only closed sets of status codes, in dependency order. No user-defined identifiers.
    const job = this.jobs.get(id);
    const evidence = s.dependsOn.map((key) => {
      const step = job?.steps.find((t) => t.id === key);
      if (!step || !done(step)) throw new Error("BOT_REQUEST_CONFLICT");
      return { status: step.status, check: step.check ?? "unknown", merged: step.merged };
    });
    return s.prompt + "\nDependency status only (no file access): " + JSON.stringify(evidence);
  }
  private async dispatch(id: string, s: BotJobStep) {
    const requestId = s.requestId!;
    this.inFlight.add(requestId);
    let error = false;
    try {
      if (s.kind === "run")
        await this.options.botService.execute({
          ...scopeOf(s),
          projectId: s.projectId!,
          turnId: s.turnId!,
          prompt: s.prompt,
          confirm: true,
          environment: s.environment,
          modelProfile: s.modelProfile,
        });
      else
        await this.requests.ask({
          ...scopeOf(s),
          initiatedBy: "job",
          question: this.reviewQuestion(id, s),
          projectIds: [],
          requestId,
        });
    } catch {
      error = true;
    } finally {
      this.inFlight.delete(requestId);
    }
    if (this.closed) return;
    this.db.runInTransaction(() => {
      const job = this.jobs.get(id);
      const current = job?.steps.find((item) => item.requestId === requestId);
      if (!job || !current || current.status !== "dispatching") return;
      const target = this.db.bots.get(s.workspaceId, s.botId);
      const turn = target && this.db.bots.find(target, "request_id", requestId);
      if (error && !turn?.runId) {
        current.status = s.kind === "review" ? "failed" : "uncertain";
        current.reason = s.kind === "review" ? "review_failed" : "dispatch_failed";
        current.retryBlocked = s.kind === "run";
        this.state.event(job, current.status, current.id);
      } else this.synchronize(job, current);
      this.state.save(job);
    });
    this.tick(this.options.nowMs());
  }
  tick(now: number) {
    if (this.closed || !this.options.active(now)) return;
    const jobs = this.jobs
      .monitoring()
      .map((job) => this.monitor(job.id))
      .filter((j): j is BotJob => !!j);
    const busy = new Set(jobs.flatMap((j) => j.steps.filter(activeStep).map((s) => s.botId)));
    let available =
      (this.options.runnerCapacity?.() ?? 4) -
      this.db.runs
        .listByStatuses(["dispatching", "running", "awaiting_approval", "cancelling"])
        .filter((r) => r.harnessState !== "finished").length;
    for (const job of jobs) {
      if (job.status !== "active") continue;
      for (const s of job.steps) {
        if (busy.size >= 4) break;
        if (!jobPolicy.readyStep(job, s, busy)) continue;
        if (s.kind === "run" && (available <= 0 || this.db.bots.hasActiveRun(s.workspaceId)))
          continue;
        if (!this.claim(job, s)) break;
        if (s.kind === "run") available--;
        busy.add(s.botId);
        const task = this.dispatch(job.id, s).catch(() => {
          /* The next scan reconciles the durable claim. */
        });
        this.dispatches.add(task);
        void task.then(() => this.dispatches.delete(task));
      }
    }
  }
  async close() {
    if (!this.closed) {
      this.closed = true;
      this.unsubscribe();
    }
    await Promise.all([this.requests.close(), ...this.dispatches]);
  }
}
