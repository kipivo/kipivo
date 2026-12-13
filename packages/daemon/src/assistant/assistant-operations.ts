import { assistantPolicy, redactSecrets, type BotFolderPort, type BotService } from "@kipivo/core";
import {
  BotJobInputSchema,
  WorkflowInputSchema,
  type Bot,
  type AssistantEvent,
  type Workflow,
  type WorkflowInput,
} from "@kipivo/protocol/domain";
import type { AssistantStorageSlice } from "@kipivo/storage";
import { ensure, digest, owner } from "./assistant-memory.js";
import type { ProviderRegistry } from "../adapters/provider-config.js";
import { folderIdentity } from "../shared/folder-identity.js";
import { choices } from "./assistant-decision.js";
import type { AssistantJobsPort } from "./ports.js";

type Options = {
  db: Pick<
    AssistantStorageSlice,
    | "assistant"
    | "botJobs"
    | "bots"
    | "runs"
    | "tasks"
    | "approvals"
    | "checkpoints"
    | "runInTransaction"
  >;
  service: BotService;
  jobs: AssistantJobsPort;
  registry: ProviderRegistry;
  folders: BotFolderPort;
  now: () => number;
  online: () => boolean;
};
function jobInput(flow: WorkflowInput) {
  return BotJobInputSchema.parse({ ...flow, reviewAt: null });
}

export class AssistantOperations {
  constructor(private o: Options) {}
  private get db() {
    return this.o.db;
  }
  workflows(bot: Bot) {
    return this.db.assistant.list(bot, "workflow");
  }
  save(bot: Bot, input: WorkflowInput) {
    const config = WorkflowInputSchema.parse(input);
    const previous = this.db.assistant.get(bot, "workflow", config.id);
    ensure(
      (previous?.version ?? 0) === config.version && (previous || this.workflows(bot).length < 50),
    );
    ensure(!config.projectId || bot.folders.some((f) => f.id === config.projectId));
    ensure(
      config.trigger !== "manual" || (!config.source && !config.projectId && !config.decision),
    );
    ensure(config.trigger === "plugin" || !config.source);
    ensure(
      [config.title, config.doneWhen, ...config.steps.map((s) => s.prompt)].every(
        (t) => redactSecrets(t) === t,
      ),
    );
    if (config.enabled || !previous) this.o.jobs.validateWorkflow(jobInput(config));
    const flow: Workflow = {
      ...config,
      version: config.version + 1,
      updatedAt: new Date(this.o.now()).toISOString(),
      blocked: false,
      lastJobId: previous?.lastJobId,
      lastEventId: previous?.lastEventId,
    };
    this.db.runInTransaction(() => {
      if (previous) this.db.assistant.remove(bot, "workflow", config.id);
      this.db.assistant.put(bot, { kind: "workflow", id: config.id, body: flow });
    });
    return flow;
  }
  private current(bot: Bot, target: { id: string; version: number }) {
    const flow = this.db.assistant.get(bot, "workflow", target.id);
    ensure(flow && flow.version === target.version);
    return flow;
  }
  remove(bot: Bot, target: { id: string; version: number }) {
    return this.db.assistant.remove(bot, "workflow", this.current(bot, target).id);
  }
  draft(bot: Bot, target: { id: string; version: number; requestId: string }) {
    const flow = this.current(bot, target);
    ensure(flow.enabled);
    return this.create(bot, flow, {
      key: digest(flow.id, flow.version, "manual", target.requestId),
    });
  }
  private create(
    bot: Bot,
    flow: Workflow,
    { key, event }: { key: string; event?: AssistantEvent },
  ) {
    return this.db.runInTransaction(() => {
      const job = this.o.jobs.workflowDraft(jobInput(flow), key);
      this.db.assistant.put(bot, {
        kind: "workflow",
        id: flow.id,
        body: {
          ...flow,
          lastJobId: job.id,
          lastEventId: event?.id,
          blocked: false,
        },
      });
      return { jobId: job.id };
    });
  }
  match(bot: Bot, event: AssistantEvent) {
    if (event.via === "pending" || event.read || event.goalId?.startsWith("flow_")) return;
    for (const flow of this.db.assistant.workflowsBefore(bot, event.id)) {
      if (!assistantPolicy.matchesWorkflow(flow, event)) continue;
      try {
        this.create(bot, flow, { key: digest(flow.id, "event", event.id), event });
      } catch {
        // An unavailable worker must not block the rest of the inbox.
        this.db.assistant.put(bot, {
          kind: "workflow",
          id: flow.id,
          body: {
            ...flow,
            blocked: true,
            lastEventId: event.id,
          },
        });
      }
    }
  }
  results(bot: Bot, id: string) {
    const job = this.db.botJobs.get(id);
    ensure(job?.botId === bot.id && job.workspaceId === bot.workspaceId);
    return job.steps.flatMap((s) => {
      const target = this.db.bots.get(s.workspaceId, s.botId);
      if (!target || target.disabled || !s.turnId || !s.requestId) return [];
      const turn = this.db.bots.find(target, "id", s.turnId);
      if (
        !turn ||
        turn.initiatedBy !== "job" ||
        turn.requestId !== s.requestId ||
        turn.threadId !== s.threadId ||
        this.db.bots.archived(target, turn.threadId)
      )
        return [];
      if (s.kind === "review")
        return [{ id: s.id, summary: redactSecrets(turn.answer).slice(0, 1600) }];
      const run = s.runId && this.db.runs.get(s.runId);
      if (
        !run ||
        run.workspaceId !== target.workspaceId ||
        turn.runId !== run.id ||
        run.projectId !== s.projectId ||
        !target.folders.some((f) => f.id === run.projectId)
      )
        return [];
      return [{ id: s.id, summary: redactSecrets(run.summary ?? "").slice(0, 800) }];
    });
  }
  recovery(bot: Bot) {
    const ws = bot.workspaceId;
    const latest = new Map(this.db.runs.list(ws).map((r) => [r.taskId, r]));
    const approvals = this.db.approvals.list(ws);
    const checkpoints = this.db.checkpoints.list(ws);
    const profile = choices(this.o.registry).find((p) => p.name === bot.modelProfile);
    const valid = new Map<string, string | undefined>();
    for (const folder of bot.folders) {
      try {
        valid.set(
          folder.id,
          folder.access === "write" && this.o.folders.valid(folder)
            ? folderIdentity(folder)
            : undefined,
        );
      } catch {
        valid.set(folder.id, undefined);
      }
    }
    return [...latest.values()].reverse().flatMap((run) => {
      if (!["failed", "interrupted"].includes(run.status) || !valid.has(run.projectId)) return [];
      const turn = this.db.bots.find(bot, "run_id", run.id);
      if (!turn) return [];
      const task = this.db.tasks.get(run.taskId);
      const decisions = approvals.filter((a) => a.runId === run.id);
      const points = checkpoints
        .filter((c) => c.runId === run.id)
        .map((c) => ({ id: c.id, label: redactSecrets(c.label), sha: c.commitSha }));
      const blocked = () => {
        if (
          this.db.assistant.get(bot, "external", turn.id) ||
          this.db.assistant.get(bot, "executor", turn.id)
        )
          return "executor" as const;
        if (turn.initiatedBy) return "managed" as const;
        if (decisions.some((a) => a.status !== "allowed")) return "approval" as const;
        if (run.retryBlocked || (decisions.length && !points.length)) return "unsafe" as const;
        if (!this.o.online()) return "offline" as const;
        if (
          this.o.service.isBusy(bot.id, turn.threadId) ||
          this.db.bots.hasActiveRun(ws, run.projectId)
        )
          return "busy" as const;
        if (
          !task ||
          !profile?.ready ||
          !valid.get(run.projectId) ||
          task.projectId !== run.projectId ||
          task.workspaceId !== ws ||
          task.modelProfile !== bot.modelProfile ||
          run.modelProfile !== bot.modelProfile ||
          run.environment !== bot.environment ||
          this.db.bots.archived(bot, turn.threadId)
        )
          return "changed" as const;
      };
      return [
        {
          runId: run.id,
          projectId: run.projectId,
          threadId: turn.threadId,
          updatedAt: run.updatedAt,
          model: run.modelProfile ?? bot.modelProfile,
          endpoint: profile?.endpoint,
          environment: run.environment ?? bot.environment,
          status: run.status,
          checkpoints: points,
          blocked: blocked(),
          revision: digest(
            owner(bot),
            run,
            task,
            profile,
            points,
            decisions,
            bot.environment,
            valid.get(run.projectId),
          ),
        },
      ];
    });
  }
  async recover(bot: Bot, input: { runId: string; revision: string; checkpointId?: string }) {
    const row = this.recovery(bot).find((r) => r.runId === input.runId);
    ensure(row && !row.blocked && row.revision === input.revision);
    const checkpointId = input.checkpointId;
    ensure(
      checkpointId ? row.checkpoints.some((c) => c.id === checkpointId) : !row.checkpoints.length,
    );
    return this.o.service.recover(bot, {
      parentId: row.runId,
      threadId: row.threadId,
      checkpointId,
    });
  }
}
