import { jobPolicy } from "@kipivo/core";
import { recall } from "../shared/context-recall.js";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { implement, ORPCError } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import { redactSecrets, type BotService, type KipivoCoreEngine } from "@kipivo/core";
import type {
  BotJob,
  BotJobInput,
  BotJobPlan,
  BotJobRevision,
  BotJobAction,
  BotJobSuggestion,
  BotJobStep,
  BotJobStepInput,
} from "@kipivo/protocol/domain";
import type { SqliteStorage } from "@kipivo/storage";
import { folderIdentity } from "./bot-knowledge-scan.js";
import type { ProviderProfileStatus } from "../adapters/provider-config.js";

type Scope = Pick<BotJob, "workspaceId" | "botId">;
type Options = {
  storage: SqliteStorage;
  botService: Pick<BotService, "execute" | "ask">;
  engine: Pick<KipivoCoreEngine, "executeCommand" | "flushOutbox" | "onWorkspaceEvent">;
  provider: (name: string) => ProviderProfileStatus | undefined;
  nowMs: () => number;
  active: (now: number) => boolean;
  runnerCapacity?: () => number;
};
const hash = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const requireState = (condition: unknown) => {
  if (!condition) throw new ORPCError("PRECONDITION_FAILED");
};
const { activeStep, done, failed, validateJobGraph } = jobPolicy;
const scopeOf = (s: Scope) => ({ botId: s.botId, workspaceId: s.workspaceId });

// Never accept a model-selected Bot, project, execution mode, or grant.
export function parseJobSuggestion(answer: string, ownerId: string): BotJobStepInput[] {
  const schema = z
    .array(
      z
        .object({
          prompt: z.string().trim().min(1).max(4000),
          after: z.array(z.number().int().min(1)).max(12),
        })
        .strict(),
    )
    .min(1)
    .max(12);
  try {
    const steps = schema.parse(
      JSON.parse(
        answer
          .trim()
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```$/, ""),
      ),
    );
    return steps.map((s, index) => {
      if (s.after.some((n) => n > index) || new Set(s.after).size !== s.after.length)
        throw new Error();
      return {
        id: "s" + (index + 1),
        kind: "review",
        botId: ownerId,
        prompt: redactSecrets(s.prompt),
        dependsOn: s.after.map((n) => "s" + n),
      };
    });
  } catch {
    throw new ORPCError("UNPROCESSABLE_CONTENT");
  }
}

export function validateBotJobGraph(steps: BotJobStepInput[]) {
  try {
    validateJobGraph(steps);
  } catch {
    throw new ORPCError("BAD_REQUEST");
  }
}
// Only explicit instructions and optional dependency status codes cross Bot boundaries. A job
// never forwards run output, files, history, parent prompts, or review answers to another Bot.
export class BotJobService {
  private readonly jobs;
  private readonly inFlight = new Set<string>();
  private closed = false;
  private wakeQueued = false;
  private readonly unsubscribe: () => void;
  constructor(private readonly options: Options) {
    this.jobs = options.storage.botJobs;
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
  private session() {
    if (this.closed || !this.options.active(this.options.nowMs()))
      throw new ORPCError("UNAUTHORIZED");
  }
  private owner(scope: Scope, threadId?: string) {
    const bot = this.db.bots.get(scope.workspaceId, scope.botId);
    if (!bot) throw new ORPCError("NOT_FOUND");
    requireState(
      !bot.disabled &&
        (!threadId || this.db.bots.threads(bot).some((t) => t.threadId === threadId)),
    );
    return bot;
  }
  private target(config: BotJobStepInput) {
    requireState(
      !config.includeChecks || (config.kind === "review" && config.dependsOn.length > 0),
    );
    const bot = this.db.bots.list().find((b) => b.id === config.botId);
    if (!bot || bot.disabled) throw new ORPCError("NOT_FOUND");
    const folder = bot.folders.find(
      (f) => f.id === config.projectId && f.workspaceId === bot.workspaceId,
    );
    // An unattended job never deploys a project to a remote host.
    if (config.kind === "run")
      requireState(folder?.access === "write" && bot.environment !== "remote");
    else requireState(!config.projectId);
    const profile = this.options.provider(bot.modelProfile);
    if (!profile) throw new ORPCError("NOT_FOUND");
    const settings = {
      botName: bot.name,
      workspaceId: bot.workspaceId,
      modelProfile: bot.modelProfile,
      provider: profile.provider,
      modelId: profile.modelId,
      endpoint: profile.baseUrl ? new URL(profile.baseUrl).origin : undefined,
      environment: bot.environment,
      folder: folder?.rootPath,
    };
    let identity: string | undefined;
    if (folder) {
      try {
        identity = folderIdentity(folder);
      } catch {
        throw new ORPCError("PRECONDITION_FAILED", { message: "BOT_FOLDER_INVALID" });
      }
    }
    const fingerprint = hash([
      bot.id,
      settings,
      bot.instructions,
      bot.memory,
      recall(this.db, bot, folder ? [folder.id] : [], redactSecrets(config.prompt), false),
      this.db.botStudio.guidance(bot, folder ? [folder.id] : []),
      bot.skills,
      identity,
      folder?.access,
      folder?.id,
      profile.baseUrl,
    ]);
    return { ...settings, fingerprint };
  }
  private match(s: BotJobStep) {
    return (
      this.target(s).fingerprint === s.fingerprint &&
      this.options.provider(s.modelProfile)?.hasApiKey
    );
  }
  private sign(job: BotJob) {
    job.digest = hash({ ...job, digest: "" });
    return job;
  }
  private event(job: BotJob, state: BotJob["events"][number]["state"], stepId?: string) {
    const at = this.now;
    job.events.push({ state, at, stepId });
    this.db.insertGoalProgress({
      goalId: job.id,
      workspaceId: job.workspaceId,
      progressId: randomUUID(),
      recordedAt: at,
      summary: stepId ? `${stepId} · ${state}` : state,
    });
  }
  private transition(job: BotJob, status: BotJob["status"]) {
    if (job.status === status) return;
    job.status = status;
    this.event(job, status);
  }
  private save(job: BotJob) {
    const goal = this.db.getGoal(job.id);
    if (!goal || goal.workspaceId !== job.workspaceId) throw new ORPCError("NOT_FOUND");
    const state =
      job.status === "completed"
        ? "completed"
        : job.status === "cancelled"
          ? "archived"
          : job.status === "draft" || job.status === "paused"
            ? "paused"
            : "active";
    job.version++;
    job.updatedAt = this.now;
    if (goal.state !== state)
      this.db.updateGoal({ ...goal, state, revision: goal.revision + 1, updatedAt: job.updatedAt });
    this.jobs.update(this.sign(job));
  }
  private lookup(scope: Scope & { id: string }) {
    const job = this.jobs.get(scope.id);
    if (!job || job.workspaceId !== scope.workspaceId || job.botId !== scope.botId)
      throw new ORPCError("NOT_FOUND");
    return job;
  }
  async suggest(input: BotJobSuggestion, executable = false): Promise<BotJobInput> {
    this.session();
    const owner = this.owner(input);
    requireState(input.confirm && input.modelProfile === owner.modelProfile);
    const title = redactSecrets(input.title),
      doneWhen = redactSecrets(input.doneWhen);
    const result = await this.options.botService.ask({
      ...scopeOf(input),
      initiatedBy: "job",
      requestId: input.requestId,
      projectIds: [],
      question:
        (executable
          ? "Write actionable tasks for one user-selected project. The user must approve the entire plan before any work begins. "
          : "") +
        "Plan this goal in the language of the supplied data. Return only a JSON array of 1 to 12 objects with exactly prompt (a self-contained instruction) and after (an array of prerequisite step numbers, 1-based, earlier steps only). Do not include credentials, permissions, files or private context. Do not execute any step. Goal data: " +
        JSON.stringify({ title, doneWhen }),
    });
    this.session();
    return {
      ...scopeOf(input),
      title,
      doneWhen,
      steps: parseJobSuggestion(result.answer, owner.id),
      reviewAt: null,
      parallelism: 2,
    };
  }
  private draftStep(s: BotJobStepInput): BotJobStep {
    return {
      ...s,
      prompt: redactSecrets(s.prompt),
      ...this.target(s),
      status: "queued",
      reason: null,
      attempts: [],
      retryBlocked: false,
      merged: false,
    };
  }
  async plan(input: BotJobPlan) {
    this.session();
    const id = "job_" + hash([input.workspaceId, input.botId, input.requestId]);
    const digest = hash([
      input.title,
      input.doneWhen,
      input.modelProfile,
      input.threadId,
      input.projectId,
      input.parallelism,
      input.reviewAt,
    ]);
    const existing = () => {
      const prior = this.jobs.get(id);
      if (
        prior &&
        (prior.workspaceId !== input.workspaceId ||
          prior.botId !== input.botId ||
          prior.planningDigest !== digest)
      )
        throw new ORPCError("CONFLICT");
      return prior;
    };
    const validate = () => {
      const owner = this.owner(input, input.threadId);
      requireState(input.confirm && input.modelProfile === owner.modelProfile);
      if (input.projectId)
        requireState(
          owner.environment !== "remote" &&
            owner.folders.some(
              (f) =>
                f.id === input.projectId &&
                f.workspaceId === owner.workspaceId &&
                f.access === "write",
            ),
        );
    };
    validate();
    const prior = existing();
    if (prior) return prior;
    // The model sees the goal, never a grant. Only this caller-supplied folder
    // can turn a review suggestion into a proposed run.
    const proposal = await this.suggest(input, !!input.projectId);
    validate();
    return (
      existing() ??
      this.saveDraft(
        {
          ...proposal,
          threadId: input.threadId,
          reviewAt: input.reviewAt,
          parallelism: input.parallelism,
          steps: proposal.steps.map((s) =>
            input.projectId ? { ...s, kind: "run", projectId: input.projectId } : s,
          ),
        },
        id,
        digest,
      )
    );
  }
  revise(input: BotJobRevision) {
    this.session();
    return this.db.runInTransaction(() => {
      const job = this.lookup(input);
      if (job.version !== input.version || job.digest !== input.confirmDigest)
        throw new ORPCError("CONFLICT");
      this.owner(job, job.threadId);
      requireState(
        (job.status === "draft" || job.status === "paused") && !job.steps.some(activeStep),
      );
      // Keep every dispatched step and retry, including their evidence and IDs.
      const locked = job.steps.filter(
        (s) => s.status !== "queued" || s.attempts.length > 0 || s.requestId,
      );
      const steps = [...locked, ...input.steps.map((s) => this.draftStep(s))];
      requireState(steps.length > 0 && steps.length <= 24);
      validateBotJobGraph(steps);
      job.steps = steps;
      job.parallelism = input.parallelism;
      job.reviewAt = input.reviewAt;
      this.event(job, "replanned");
      this.save(job);
      return job;
    });
  }
  validateWorkflow(input: BotJobInput) {
    this.session();
    this.owner(input);
    validateBotJobGraph(input.steps);
    for (const step of input.steps) this.target(step);
  }
  workflowDraft(input: BotJobInput, key: string) {
    this.session();
    const id = "flow_" + hash([input.workspaceId, input.botId, key]);
    const prior = this.jobs.get(id);
    if (prior) {
      requireState(prior.workspaceId === input.workspaceId && prior.botId === input.botId);
      return prior;
    }
    return this.saveDraft(input, id);
  }
  create(input: BotJobInput) {
    return this.saveDraft(input, randomUUID());
  }
  private saveDraft(input: BotJobInput, id: string, planningDigest?: string) {
    this.session();
    validateBotJobGraph(input.steps);
    this.owner(input, input.threadId);
    const now = this.now;
    const job = this.sign({
      ...input,
      id,
      planningDigest,
      createdAt: now,
      updatedAt: now,
      version: 1,
      status: "draft",
      digest: "",
      notes: [],
      title: redactSecrets(input.title),
      doneWhen: redactSecrets(input.doneWhen),
      events: [{ at: now, state: "draft" }],
      steps: input.steps.map((s) => this.draftStep(s)),
    });
    this.db.runInTransaction(() => {
      this.db.insertGoal({
        goalId: job.id,
        workspaceId: job.workspaceId,
        title: job.title,
        kind: "outcome",
        state: "paused",
        domain: "bot-job",
        description: null,
        rules: [],
        doneWhen: [job.doneWhen],
        createdAt: now,
        updatedAt: now,
        revision: 1,
      });
      this.jobs.insert(job);
    });
    return job;
  }
  updates(input: Scope & { threadId: string }) {
    this.session();
    this.owner(input, input.threadId);
    return this.jobs.thread(input.workspaceId, input.botId, input.threadId).map((j) => ({
      id: j.id,
      title: j.title,
      status: j.status,
      updatedAt: j.updatedAt,
      reviewAt: j.reviewAt,
      completed: j.steps.filter(done).length,
      total: j.steps.length,
      approvals: j.steps.filter((s) => s.status === "awaiting_approval").length,
    }));
  }
  list(scope: Scope) {
    this.session();
    return this.jobs.list(scope.workspaceId, scope.botId);
  }
  get(target: Scope & { id: string }) {
    this.session();
    return this.lookup(target);
  }
  act(input: BotJobAction) {
    this.session();
    const job = this.db.runInTransaction(() => {
      const job = this.lookup(input);
      if (input.version !== job.version) throw new ORPCError("CONFLICT");
      if (input.action !== "refresh" && input.action !== "pause") {
        requireState(job.digest && job.digest === input.confirmDigest);
      }
      requireState(job.status !== "completed" && job.status !== "cancelled");
      if (input.action !== "cancel" && input.action !== "pause") this.owner(job, job.threadId);
      switch (input.action) {
        case "start":
        case "resume": {
          requireState(job.status === (input.action === "start" ? "draft" : "paused"));
          for (const s of job.steps) if (s.status === "queued") requireState(this.match(s));
          this.transition(job, "active");
          break;
        }
        case "refresh": {
          requireState(["paused", "blocked", "draft"].includes(job.status));
          for (const s of job.steps)
            if (s.status === "queued" || s.status === "failed") Object.assign(s, this.target(s));
          break;
        }
        case "pause": {
          requireState(["active", "blocked", "verifying"].includes(job.status));
          this.transition(job, "paused");
          break;
        }
        case "cancel": {
          for (const s of job.steps) {
            if (s.status === "queued" || activeStep(s)) {
              if (!s.runId && s.requestId && s.kind === "run") {
                const bot = this.db.bots.get(s.workspaceId, s.botId);
                const turn = bot && this.db.bots.find(bot, "request_id", s.requestId);
                if (turn?.runId) s.runId = turn.runId;
              }
              s.status = "cancelled";
              this.event(job, "cancelled", s.id);
            }
          }
          this.transition(job, "cancelled");
          break;
        }
        case "accept":
        case "retry": {
          requireState(job.status === "blocked");
          const s = job.steps.find((step) => step.id === input.stepId);
          if (!s || !failed(s)) throw new ORPCError("BAD_REQUEST");
          if (input.action === "retry") {
            requireState(
              s.status === "failed" && !s.retryBlocked && this.match(s) && s.attempts.length < 3,
            );
            s.attempts.push({
              at: this.now,
              turnId: s.turnId,
              runId: s.runId,
              threadId: s.threadId,
              status: s.status,
            });
            delete s.turnId;
            delete s.runId;
            delete s.requestId;
            delete s.threadId;
            delete s.check;
            s.reason = null;
            s.status = "queued";
            s.merged = false;
          } else {
            requireState(input.note && (!s.runId || this.db.getRun(s.runId)?.status !== "unknown"));
            job.notes.push({ at: this.now, stepId: s.id, note: redactSecrets(input.note!) });
            s.status = "accepted";
          }
          this.event(job, s.status, s.id);
          this.transition(job, "active");
          break;
        }
        case "complete": {
          requireState(job.status === "verifying" && job.steps.every(done) && input.note);
          for (const s of job.steps)
            if (s.runId && s.status === "succeeded") {
              const run = this.db.getRun(s.runId);
              requireState(
                run &&
                  ["succeeded", "merged"].includes(run.status) &&
                  run.lastCheck?.status !== "failed" &&
                  run.lastCheck?.status !== "running",
              );
            }
          job.notes.push({ at: this.now, note: redactSecrets(input.note!) });
          this.transition(job, "completed");
          break;
        }
      }
      this.save(job);
      return job;
    });
    if (input.action === "cancel") this.cancelRuns(job);
    else this.tick(this.options.nowMs());
    return this.lookup(input);
  }
  private cancelRuns(job: BotJob) {
    for (const step of job.steps) {
      if (!step.runId || step.status !== "cancelled") continue;
      const run = this.db.getRun(step.runId);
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
    const run = s.runId ? this.db.getRun(s.runId) : undefined;
    if (s.kind === "review" && turn) {
      s.status = "review_ready";
    } else if (!run || run.workspaceId !== s.workspaceId || run.projectId !== s.projectId) {
      s.status = "uncertain";
      s.reason = "unknown";
      s.retryBlocked = true;
    } else {
      s.check = run.lastCheck?.status;
      s.merged = run.status === "merged";
      const approvals = this.db
        .listApprovals(s.workspaceId)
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
    if (before !== JSON.stringify(s)) this.event(job, s.status, s.id);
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
          this.event(job, "review_due");
        if (job.steps.every(done)) this.transition(job, "verifying");
        else if (job.steps.some(failed)) this.transition(job, "blocked");
        else this.transition(job, "active");
      }
      if (before !== job.events.length) this.save(job);
      return job;
    });
  }
  // Claim before dispatch. A restart reconciles by request/turn ID, never by resending.
  private claim(job: BotJob, s: BotJobStep) {
    return this.db.runInTransaction(() => {
      try {
        this.owner(job, job.threadId);
        requireState(this.match(s));
      } catch {
        s.reason = "target_changed";
        this.transition(job, "paused");
        this.save(job);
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
      this.event(job, "dispatching", s.id);
      this.save(job);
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
        await this.options.botService.ask({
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
        this.event(job, current.status, current.id);
      } else this.synchronize(job, current);
      this.save(job);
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
      this.db
        .listRunsByStatuses(["dispatching", "running", "awaiting_approval", "cancelling"])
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
        void this.dispatch(job.id, s).catch(() => {
          /* The next scan reconciles the durable claim. */
        });
      }
    }
  }
  close() {
    this.closed = true;
    this.unsubscribe();
  }
}

export function createBotJobRouter(service: BotJobService) {
  const api = implement(coreContract.botJobs);
  return api.router({
    updates: api.updates.handler(({ input }) => service.updates(input)),
    plan: api.plan.handler(({ input }) => service.plan(input)),
    revise: api.revise.handler(({ input }) => service.revise(input)),
    suggest: api.suggest.handler(({ input }) => service.suggest(input)),
    list: api.list.handler(({ input }) => service.list(input)),
    get: api.get.handler(({ input }) => service.get(input)),
    create: api.create.handler(({ input }) => service.create(input)),
    act: api.act.handler(({ input }) => service.act(input)),
  });
}
