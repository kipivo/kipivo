import { jobPolicy, redactSecrets } from "@kipivo/core";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { implement, ORPCError } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import {
  BotJobState,
  type Scope,
  type BotJobOptions,
  hash,
  requireState,
  scopeOf,
} from "./bot-job-state.js";
import { BotJobExecution } from "./bot-job-execution.js";
import type {
  BotJobInput,
  BotJobPlan,
  BotJobRevision,
  BotJobAction,
  BotJobSuggestion,
  BotJobStep,
  BotJobStepInput,
} from "@kipivo/protocol/domain";

const { activeStep, done, failed, validateJobGraph } = jobPolicy;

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
  private readonly state: BotJobState;
  private readonly execution: BotJobExecution;

  constructor(private readonly options: BotJobOptions) {
    this.jobs = options.storage.botJobs;
    this.state = new BotJobState(options);
    this.execution = new BotJobExecution(options, this.state);
  }

  tick(now: number) {
    this.execution.tick(now);
  }
  close() {
    return this.execution.close();
  }
  private get db() {
    return this.options.storage;
  }
  private get now() {
    return new Date(this.options.nowMs()).toISOString();
  }
  private session() {
    if (this.execution.isClosed || !this.options.active(this.options.nowMs()))
      throw new ORPCError("UNAUTHORIZED");
  }
  async suggest(input: BotJobSuggestion, executable = false): Promise<BotJobInput> {
    this.session();
    const owner = this.state.owner(input);
    requireState(input.confirm && input.modelProfile === owner.modelProfile);
    const title = redactSecrets(input.title),
      doneWhen = redactSecrets(input.doneWhen);
    const result = await this.execution.requests.ask({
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
      ...this.state.target(s),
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
      const owner = this.state.owner(input, input.threadId);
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
      const job = this.state.lookup(input);
      if (job.version !== input.version || job.digest !== input.confirmDigest)
        throw new ORPCError("CONFLICT");
      this.state.owner(job, job.threadId);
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
      this.state.event(job, "replanned");
      this.state.save(job);
      return job;
    });
  }
  validateWorkflow(input: BotJobInput) {
    this.session();
    this.state.owner(input);
    validateBotJobGraph(input.steps);
    for (const step of input.steps) this.state.target(step);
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
    this.state.owner(input, input.threadId);
    const now = this.now;
    const job = this.state.sign({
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
      this.db.goals.insert({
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
    this.state.owner(input, input.threadId);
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
    return this.state.lookup(target);
  }
  act(input: BotJobAction) {
    this.session();
    const job = this.db.runInTransaction(() => {
      const job = this.state.lookup(input);
      if (input.version !== job.version) throw new ORPCError("CONFLICT");
      if (input.action !== "refresh" && input.action !== "pause") {
        requireState(job.digest && job.digest === input.confirmDigest);
      }
      requireState(job.status !== "completed" && job.status !== "cancelled");
      if (input.action !== "cancel" && input.action !== "pause")
        this.state.owner(job, job.threadId);
      switch (input.action) {
        case "start":
        case "resume": {
          requireState(job.status === (input.action === "start" ? "draft" : "paused"));
          for (const s of job.steps) if (s.status === "queued") requireState(this.state.match(s));
          this.state.transition(job, "active");
          break;
        }
        case "refresh": {
          requireState(["paused", "blocked", "draft"].includes(job.status));
          for (const s of job.steps)
            if (s.status === "queued" || s.status === "failed")
              Object.assign(s, this.state.target(s));
          break;
        }
        case "pause": {
          requireState(["active", "blocked", "verifying"].includes(job.status));
          this.state.transition(job, "paused");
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
              this.state.event(job, "cancelled", s.id);
            }
          }
          this.state.transition(job, "cancelled");
          break;
        }
        case "accept":
        case "retry": {
          requireState(job.status === "blocked");
          const s = job.steps.find((step) => step.id === input.stepId);
          if (!s || !failed(s)) throw new ORPCError("BAD_REQUEST");
          if (input.action === "retry") {
            requireState(
              s.status === "failed" &&
                !s.retryBlocked &&
                this.state.match(s) &&
                s.attempts.length < 3,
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
            requireState(
              input.note && (!s.runId || this.db.runs.get(s.runId)?.status !== "unknown"),
            );
            job.notes.push({ at: this.now, stepId: s.id, note: redactSecrets(input.note!) });
            s.status = "accepted";
          }
          this.state.event(job, s.status, s.id);
          this.state.transition(job, "active");
          break;
        }
        case "complete": {
          requireState(job.status === "verifying" && job.steps.every(done) && input.note);
          for (const s of job.steps)
            if (s.runId && s.status === "succeeded") {
              const run = this.db.runs.get(s.runId);
              requireState(
                run &&
                  ["succeeded", "merged"].includes(run.status) &&
                  run.lastCheck?.status !== "failed" &&
                  run.lastCheck?.status !== "running",
              );
            }
          job.notes.push({ at: this.now, note: redactSecrets(input.note!) });
          this.state.transition(job, "completed");
          break;
        }
      }
      this.state.save(job);
      return job;
    });
    if (input.action === "cancel") this.execution.cancelRuns(job);
    else this.tick(this.options.nowMs());
    return this.state.lookup(input);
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
