import { createHash, randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { redactSecrets, type BotService, type KipivoCoreEngine } from "@kipivo/core";
import type { BotJob, BotJobStep, BotJobStepInput } from "@kipivo/protocol/domain";
import { recall } from "../shared/context-recall.js";
import type { BotStorageSlice } from "@kipivo/storage";
import { folderIdentity } from "./bot-knowledge-scan.js";
import type { ProviderProfileStatus } from "../adapters/provider-config.js";

type Storage = Pick<
  BotStorageSlice,
  | "assistant"
  | "botLibrary"
  | "botJobs"
  | "botStudio"
  | "bots"
  | "goals"
  | "runs"
  | "approvals"
  | "runInTransaction"
>;

export type Scope = Pick<BotJob, "workspaceId" | "botId">;
export type BotJobOptions = {
  storage: Storage;
  botService: Pick<BotService, "execute" | "ask">;
  engine: Pick<KipivoCoreEngine, "executeCommand" | "flushOutbox" | "onWorkspaceEvent">;
  provider: (name: string) => ProviderProfileStatus | undefined;
  nowMs: () => number;
  active: (now: number) => boolean;
  runnerCapacity?: () => number;
};
export const hash = (input: unknown) =>
  createHash("sha256").update(JSON.stringify(input)).digest("hex");
export const requireState = (condition: unknown) => {
  if (!condition) throw new ORPCError("PRECONDITION_FAILED");
};
export const scopeOf = (s: Scope) => ({ botId: s.botId, workspaceId: s.workspaceId });

// All state changes are synchronous. The caller owns the transaction.
export class BotJobState {
  constructor(private readonly options: Pick<BotJobOptions, "storage" | "provider" | "nowMs">) {}
  private get db() {
    return this.options.storage;
  }
  private get now() {
    return new Date(this.options.nowMs()).toISOString();
  }
  owner(scope: Scope, threadId?: string) {
    const bot = this.db.bots.get(scope.workspaceId, scope.botId);
    if (!bot) throw new ORPCError("NOT_FOUND");
    requireState(
      !bot.disabled &&
        (!threadId || this.db.bots.threads(bot).some((t) => t.threadId === threadId)),
    );
    return bot;
  }
  target(config: BotJobStepInput) {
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
      recall(this.db, bot, {
        projects: folder ? [folder.id] : [],
        query: redactSecrets(config.prompt),
        track: false,
      }),
      this.db.botStudio.guidance(bot, folder ? [folder.id] : []),
      bot.skills,
      identity,
      folder?.access,
      folder?.id,
      profile.baseUrl,
    ]);
    return { ...settings, fingerprint };
  }
  match(s: BotJobStep) {
    return (
      this.target(s).fingerprint === s.fingerprint &&
      this.options.provider(s.modelProfile)?.hasApiKey
    );
  }
  sign(job: BotJob) {
    job.digest = hash({ ...job, digest: "" });
    return job;
  }
  event(job: BotJob, state: BotJob["events"][number]["state"], stepId?: string) {
    const at = this.now;
    job.events.push({ state, at, stepId });
    this.db.goals.insertProgress({
      goalId: job.id,
      workspaceId: job.workspaceId,
      progressId: randomUUID(),
      recordedAt: at,
      summary: stepId ? `${stepId} · ${state}` : state,
    });
  }
  transition(job: BotJob, status: BotJob["status"]) {
    if (job.status === status) return;
    job.status = status;
    this.event(job, status);
  }
  save(job: BotJob) {
    const goal = this.db.goals.get(job.id);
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
      this.db.goals.update({
        ...goal,
        state,
        revision: goal.revision + 1,
        updatedAt: job.updatedAt,
      });
    this.db.botJobs.update(this.sign(job));
  }
  lookup(scope: Scope & { id: string }) {
    const job = this.db.botJobs.get(scope.id);
    if (!job || job.workspaceId !== scope.workspaceId || job.botId !== scope.botId)
      throw new ORPCError("NOT_FOUND");
    return job;
  }
}
