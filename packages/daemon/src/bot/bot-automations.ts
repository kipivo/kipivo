import type { DraftOptions } from "./chat-tools/types.js";
import { recall } from "../shared/context-recall.js";
import { githubObservation } from "./bot-automations-github.js";
import { reviewBot } from "./bot-review.js";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { coreContract } from "@kipivo/contract/core";
import { redactSecrets, type BotService, type KipivoCoreEngine } from "@kipivo/core";
import {
  BotAutomationInputSchema,
  type BotAutomation,
  type BotAutomationInput,
  type BotAutomationReceipt,
  type BotAutomationAction,
  type BotAutomationReason,
  type BotFolder,
  type Run,
} from "@kipivo/protocol/domain";
import type { BotStorageSlice } from "@kipivo/storage";
import { implement, ORPCError } from "@orpc/server";
import type { ProviderProfileStatus } from "../adapters/provider-config.js";
import {
  folderIdentity,
  knowledgeHead,
  validWatchedFile,
  watchedFileRevision,
} from "./bot-knowledge-scan.js";
import { botPlanOccurrence, nextBotPlanAt } from "./bot-schedule.js";

type Storage = Pick<
  BotStorageSlice,
  | "assistant"
  | "botLibrary"
  | "botAutomations"
  | "botStudio"
  | "bots"
  | "receipts"
  | "projects"
  | "runs"
  | "approvals"
  | "runInTransaction"
>;

type Scope = Pick<BotAutomation, "workspaceId" | "botId">;
type Target = Scope & { id: string };
type Options = {
  scheduledTools?: (scope: Scope) => unknown[];
  githubFetch?: typeof fetch;
  storage: Storage;
  botService: Pick<BotService, "execute" | "isBusy"> & Partial<Pick<BotService, "ask">>;
  engine: Pick<KipivoCoreEngine, "onWorkspaceEvent" | "skills">;
  validFolder: (project: BotFolder) => boolean;
  active: (now: number) => boolean;
  provider: (name: string) => ProviderProfileStatus | undefined;
  nowMs: () => number;
};
type Observation = { cursor: string; trigger?: BotAutomationReceipt["trigger"] };
const iso = (now: number) => new Date(now).toISOString();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function isOneShotChat(item: BotAutomation) {
  return item.mode === "chat" && item.schedule.kind === "interval" && item.maxRuns === 1;
}
function pollInterval(schedule: BotAutomationInput["schedule"]) {
  return "repository" in schedule ? 300_000 : 60_000;
}
function nextAtFor(schedule: BotAutomationInput["schedule"], now: number) {
  return schedule.kind === "event"
    ? iso(now + pollInterval(schedule))
    : nextBotPlanAt(schedule, now);
}
function requireState(ok: unknown): asserts ok {
  if (!ok) throw new ORPCError("PRECONDITION_FAILED");
}

// A version digest binds UI confirmation to a single mutation. A separate immutable grant
// binds each future occurrence to the exact approved scope, prompt, schedule and limits.
function grant(record: BotAutomation) {
  return hash([record.id, BotAutomationInputSchema.parse(record), record.fingerprint]);
}

export class BotAutomationService {
  private readonly store;
  private readonly probing = new Set<string>();
  private readonly inFlight = new Set<string>();
  private readonly unsubscribe: () => void;
  private closed = false;
  private reminderTimer?: NodeJS.Timeout;
  private reconciling = false;
  constructor(private readonly options: Options) {
    this.store = options.storage.botAutomations;
    this.unsubscribe = options.engine.onWorkspaceEvent((event) => {
      if (this.closed || this.reconciling || !["run", "approval"].includes(event.entityType))
        return;
      this.reconciling = true;
      queueMicrotask(() => {
        this.reconciling = false;
        if (this.closed) return;
        try {
          this.reconcile(this.options.nowMs());
        } catch {
          /* Pending receipts remain durable and will be reconciled on the next heartbeat. */
        }
      });
    });
    this.scheduleReminder();
  }
  // Wake one-shot chats at their deadline, using the same transactional claim as the heartbeat.
  private scheduleReminder() {
    clearTimeout(this.reminderTimer);
    if (this.closed) return;
    const next = this.store.enabled().find(isOneShotChat);
    if (!next) return;
    const wait = Date.parse(next.nextAt) - this.options.nowMs();
    this.reminderTimer = setTimeout(
      () => {
        if (this.closed) return;
        try {
          const now = this.options.nowMs();
          for (const item of this.store.enabled()) {
            if (isOneShotChat(item) && Date.parse(item.nextAt) <= now) this.launch(item, now);
          }
          this.scheduleReminder();
        } catch {
          // The normal heartbeat recovers durable reminders after a failed wake.
        }
      },
      Math.min(2_147_483_647, wait <= 0 ? 1000 : wait),
    );
    this.reminderTimer.unref();
  }
  close() {
    this.closed = true;
    clearTimeout(this.reminderTimer);
    this.unsubscribe();
  }
  private get db() {
    return this.options.storage;
  }
  private session() {
    const now = this.options.nowMs();
    if (this.closed || !this.options.active(now)) throw new ORPCError("UNAUTHORIZED");
    return now;
  }
  private target(
    config: BotAutomationInput & Partial<Pick<BotAutomation, "modelSource" | "modelProfile">>,
    requireKey: boolean,
    options?: { allowPendingThread?: boolean },
  ) {
    const bot = this.db.bots.get(config.workspaceId, config.botId);
    const isChat = config.mode === "chat";
    if (config.delivery === "message") {
      requireState(isChat && config.schedule.kind === "interval" && config.maxRuns === 1);
    }
    requireState(bot && !bot.disabled && (isChat || bot.environment !== "remote"));
    if (!options?.allowPendingThread) {
      requireState(this.db.bots.threads(bot).some((t) => t.threadId === config.threadId));
    }
    // Revalidate the exact approved profile. A change of the Bot default is
    // unrelated to an explicit conversation selection. Never silently reroute.
    const pinned = config.modelSource === "conversation";
    if (pinned) requireState(isChat && !config.delivery && config.modelProfile);
    const modelProfile = pinned ? config.modelProfile! : bot.modelProfile;
    const profile = this.options.provider(modelProfile);
    requireState(
      profile &&
        profile.name === modelProfile &&
        (!requireKey || config.delivery === "message" || profile.hasApiKey),
    );
    if (isChat) {
      requireState(!config.projectId && config.schedule.kind !== "event");
      const settings = {
        modelProfile,
        ...(pinned ? { modelSource: "conversation" as const } : {}),
        provider: profile.provider,
        modelId: profile.modelId,
        endpoint: profile.baseUrl ? new URL(profile.baseUrl).origin : undefined,
      } as const;
      const fingerprint = hash([
        "chat",
        ...(config.delivery === "message"
          ? []
          : (this.options.scheduledTools?.({ workspaceId: bot.workspaceId, botId: bot.id }) ?? [])),
        bot.id,
        bot.workspaceId,
        bot.name,
        bot.instructions,
        bot.memory,
        bot.skills.map((name) => [name, this.options.engine.skills.get(name)]),
        settings,
        profile.baseUrl,
        profile.secretKeyName,
        profile.maxTokens,
        profile.contextWindow,
      ]);
      return { ...settings, fingerprint };
    }
    requireState(config.projectId);
    const folder = bot.folders.find(
      (f) => f.workspaceId === bot.workspaceId && f.id === config.projectId,
    );
    requireState(folder && folder.access === "write" && this.options.validFolder(folder));
    const { schedule } = config;
    if (schedule.kind === "event") {
      if (schedule.event === "git_commit") requireState(folder.kind === "git");
      if (schedule.event === "file_changed") requireState(validWatchedFile(schedule.path));
    }
    const identity = lstatSync(folder.rootPath, { bigint: true, throwIfNoEntry: false });
    requireState(identity && identity.isDirectory());
    const environment = bot.environment;
    requireState(environment !== "remote");
    const settings = {
      modelProfile: bot.modelProfile,
      environment,
      folder: folder.rootPath,
      provider: profile.provider,
      modelId: profile.modelId,
      endpoint: profile.baseUrl ? new URL(profile.baseUrl).origin : undefined,
    } as const;
    const fingerprint = hash([
      bot.id,
      bot.workspaceId,
      bot.name,
      bot.instructions,
      bot.memory,
      recall(this.db, bot, { projects: [folder.id], query: config.prompt, track: false }),
      this.db.botStudio.guidance(bot, [folder.id]),
      bot.skills.map((name) => [name, this.options.engine.skills.get(name)]),
      settings,
      folder.id,
      folder.kind,
      folder.access,
      identity.dev.toString(),
      identity.ino.toString(),
      identity.birthtimeNs.toString(),
      profile.baseUrl,
      profile.secretKeyName,
      profile.maxTokens,
      profile.contextWindow,
    ]);
    return { ...settings, fingerprint };
  }
  private lookup(input: Target) {
    const record = this.store.get(input.id);
    if (!record || input.botId !== record.botId || input.workspaceId !== record.workspaceId)
      throw new ORPCError("NOT_FOUND");
    return record;
  }
  create(input: BotAutomationInput & { fromRunId?: string }, options?: DraftOptions) {
    const now = this.session();
    const config = BotAutomationInputSchema.parse(input);
    // Revalidate the suggestion at save time, even if the client kept a draft open.
    if (input.fromRunId !== undefined) {
      const bot = this.db.bots.get(config.workspaceId, config.botId);
      requireState(bot && !bot.disabled && config.mode !== "chat" && config.projectId);
      const source = reviewBot(this.db, bot, {
        skills: [],
        projectId: config.projectId,
      }).drafts.get(input.fromRunId);
      if (!source || source.threadId !== config.threadId)
        throw new ORPCError("PRECONDITION_FAILED", { message: "BOT_REPEAT_STALE" });
    }
    config.prompt = redactSecrets(config.prompt);
    // Only the trusted chat runtime supplies the profile, never tool arguments.
    const target = this.target(
      options?.chatModelProfile
        ? { ...config, modelSource: "conversation", modelProfile: options.chatModelProfile }
        : config,
      false,
      options,
    );
    return this.store.insert({
      ...config,
      name: redactSecrets(config.name),
      ...target,
      id: randomUUID(),
      version: 1,
      createdAt: iso(now),
      updatedAt: iso(now),
      status: "draft",
      reason: null,
      attempts: 0,
      consecutiveFailures: 0,
      nextAt: nextAtFor(config.schedule, now),
      digest: "",
    });
  }
  get(input: Target) {
    this.session();
    return this.lookup(input);
  }
  list(input: Scope) {
    this.session();
    return this.store.listWithLatestRun(input.workspaceId, input.botId);
  }
  history(input: Target & { before?: string }) {
    this.session();
    return this.store.history(this.lookup(input).id, input.before);
  }
  private async sample(record: BotAutomation): Promise<Observation> {
    const { schedule, projectId, eventCursor } = record;
    requireState(schedule.kind === "event" && schedule.event !== "check_failed");
    if ("repository" in schedule)
      return githubObservation(schedule, eventCursor, this.options.githubFetch);
    requireState(projectId);
    const project = this.db.projects.get(projectId);
    requireState(project && project.workspaceId === record.workspaceId);
    const identity = folderIdentity(project);
    if (schedule.event === "git_commit") {
      const head = await knowledgeHead(project, identity);
      return {
        cursor: head,
        trigger: head !== eventCursor ? { event: "git_commit", head } : undefined,
      };
    }
    const cursor = await watchedFileRevision(project, schedule.path, identity);
    const change =
      cursor === "missing" ? "deleted" : eventCursor === "missing" ? "created" : "modified";
    return {
      cursor,
      trigger:
        cursor !== eventCursor && eventCursor !== "rebase"
          ? { event: "file_changed", path: schedule.path, change }
          : undefined,
    };
  }
  async act(input: BotAutomationAction) {
    this.session();
    const reviewed = this.lookup(input);
    let baseline: string | undefined;
    if (
      input.action === "enable" &&
      reviewed.schedule.kind === "event" &&
      reviewed.schedule.event !== "check_failed"
    ) {
      requireState(
        (reviewed.status === "draft" || reviewed.status === "paused") &&
          input.confirmDigest === reviewed.digest &&
          input.version === reviewed.version &&
          this.target(reviewed, true).fingerprint === reviewed.fingerprint,
      );
      try {
        baseline = (await this.sample(reviewed)).cursor;
      } catch {
        throw new ORPCError("PRECONDITION_FAILED", { message: "BOT_EVENT_UNAVAILABLE" });
      }
    }
    const now = this.session();
    const updated = this.db.runInTransaction(() => {
      const record = this.lookup(input);
      if (record.version !== input.version) throw new ORPCError("CONFLICT");
      requireState(record.status !== "removed");
      const at = iso(now);
      if (input.action === "remove") {
        requireState(input.confirmDigest === record.digest);
        return this.store.update(
          { ...record, status: "removed", reason: "manual", prompt: "[removed]" },
          at,
        );
      }
      if (input.action === "pause") {
        requireState(record.status === "enabled");
        return this.store.pause(record, "manual", at);
      }
      requireState(record.status === "draft" || record.status === "paused");
      requireState(
        record.attempts < record.maxRuns &&
          !this.store.pending().some((r) => r.automationId === record.id),
      );
      const target = this.target(record, input.action === "enable");
      const nextAt = nextAtFor(record.schedule, now);
      if (input.action === "refresh") {
        return this.store.update(
          { ...record, ...target, nextAt, eventCursor: undefined, status: "draft", reason: null },
          at,
        );
      }
      requireState(
        input.action === "enable" &&
          record.digest === input.confirmDigest &&
          target.fingerprint === record.fingerprint,
      );
      const eventCursor =
        record.schedule.kind === "event" && record.schedule.event === "check_failed"
          ? String(this.store.workspaceCursor(record.workspaceId))
          : baseline;
      return this.store.update(
        { ...record, eventCursor, nextAt, status: "enabled", reason: null, consecutiveFailures: 0 },
        at,
        grant(record),
      );
    });
    if (isOneShotChat(updated)) this.scheduleReminder();
    return updated;
  }
  private reconcile(now: number) {
    for (const receipt of this.store.pending()) {
      if (this.inFlight.has(receipt.id)) continue;
      this.db.runInTransaction(() => this.observe(receipt.id, now, false));
    }
  }
  // After an interrupted handoff, attach only evidence that already exists. No replay, even if
  // the process died between committing a claim and creating the task.
  private observe(id: string, now: number, dispatchError: boolean) {
    const receipt = this.store.receipt(id);
    if (!receipt || receipt.completedAt) return;
    const record = this.store.get(receipt.automationId);
    if (!record) return;
    const bot = this.db.bots.get(receipt.workspaceId, receipt.botId);
    if (record.mode === "chat") {
      const recorded = bot && this.db.bots.findRequest(bot, id)?.turn;
      if (recorded && recorded.threadId === receipt.threadId) {
        this.finish(
          record,
          { ...receipt, turnId: recorded.id },
          { now, status: "succeeded", reason: null, stop: false },
        );
      } else {
        this.finish(record, receipt, {
          now,
          status: dispatchError ? "failed" : "uncertain",
          reason: dispatchError ? "dispatch_failed" : "unknown",
          stop: !dispatchError,
        });
      }
      return;
    }
    const turn = bot && receipt.turnId && this.db.bots.find(bot, "id", receipt.turnId);
    let linked = turn && turn.threadId === receipt.threadId && turn.requestId === id && turn.runId;
    // BotService commits the run before attaching it to the conversation. Recover this
    // narrow crash window from the scoped command receipt, without invoking execution.
    if (!linked && turn && turn.threadId === receipt.threadId && turn.requestId === id) {
      const command = this.db.receipts.get(`bot_${turn.id}_run.start`);
      if (
        command &&
        command.workspaceId === receipt.workspaceId &&
        command.deviceId === receipt.botId &&
        command.commandType === "run.start"
      ) {
        const result = JSON.parse(command.resultJson);
        const known =
          result.ok === true && typeof result.data?.runId === "string"
            ? this.db.runs.get(result.data.runId)
            : null;
        if (
          known &&
          known.workspaceId === receipt.workspaceId &&
          known.projectId === receipt.projectId
        ) {
          linked = known.id;
          this.db.bots.attachRun(turn, known.id);
        }
      }
    }
    const run = linked ? this.db.runs.get(linked) : null;
    if (!run || run.workspaceId !== receipt.workspaceId || run.projectId !== receipt.projectId) {
      this.finish(record, receipt, {
        now,
        status: "uncertain",
        reason: dispatchError ? "dispatch_failed" : "unknown",
        stop: true,
      });
      return;
    }
    const statusChanged = receipt.runId !== run.id;
    receipt.runId = run.id;
    switch (run.status) {
      case "unknown":
      case "interrupted":
        this.finish(record, receipt, {
          now,
          status: "uncertain",
          reason: "interrupted",
          stop: true,
        });
        return;
      case "failed":
      case "cancelled":
      case "merged":
      case "succeeded":
        this.terminal({ record, receipt, run, now });
        return;
      default: {
        const status = run.status === "awaiting_approval" ? "awaiting_approval" : "running";
        if (statusChanged || status !== receipt.status) this.store.save({ ...receipt, status });
      }
    }
  }
  private terminal({
    record,
    receipt,
    run,
    now,
  }: {
    record: BotAutomation;
    receipt: BotAutomationReceipt;
    run: Run;
    now: number;
  }) {
    const approvals = this.db.approvals
      .list(run.workspaceId)
      .filter((a) => a.runId === run.id && a.executionId === run.executionId);
    if (
      approvals.some(
        (a) => a.status === "denied" || a.status === "expired" || a.status === "pending",
      )
    )
      this.finish(record, receipt, { now, status: "failed", reason: "rejected", stop: true });
    else if (run.status === "cancelled")
      this.finish(record, receipt, { now, status: "cancelled", reason: "cancelled", stop: true });
    else if (run.status === "failed")
      this.finish(record, receipt, {
        now,
        status: "failed",
        reason: "run_failed",
        stop: !!run.retryBlocked || approvals.length > 0,
      });
    else this.finish(record, receipt, { now, status: "succeeded", reason: null, stop: false });
  }
  private finish(
    record: BotAutomation,
    receipt: BotAutomationReceipt,
    {
      now,
      status,
      reason,
      stop,
    }: {
      now: number;
      status: "succeeded" | "cancelled" | "uncertain" | "failed";
      reason: BotAutomationReason | null;
      stop: boolean;
    },
  ) {
    const at = iso(Math.max(now, Date.parse(receipt.startedAt)));
    this.store.save({ ...receipt, status, reason, completedAt: at });
    if (record.status === "removed") return;
    const consecutiveFailures = status === "succeeded" ? 0 : record.consecutiveFailures + 1;
    const next = { ...record, consecutiveFailures };
    if (record.status === "enabled" && (stop || consecutiveFailures >= record.failureLimit)) {
      this.store.pause(next, stop && reason ? reason : "failure_limit", at);
    } else if (record.consecutiveFailures !== consecutiveFailures) this.store.update(next, at);
  }
  private claim(record: BotAutomation, now: number, observation?: Observation) {
    const { id } = record;
    if (record.status !== "enabled") return;
    const at = iso(now);
    const due = record.nextAt <= at;
    let reason: BotAutomationReason | null = null;
    if (!this.options.active(now)) reason = "auth_expired";
    else if (record.attempts >= record.maxRuns) reason = "limit";
    else if (!due) return;
    else {
      try {
        const target = this.target(record, true);
        if (target.fingerprint !== record.fingerprint || grant(record) !== this.store.grant(id))
          reason = "target_changed";
      } catch {
        reason = "scope_changed";
      }
    }
    if (!due) {
      if (reason) this.store.pause(record, reason, at);
      return;
    }
    const { schedule } = record;
    const nextAt =
      schedule.kind === "event"
        ? iso(
            now -
              ((now - Date.parse(record.nextAt)) % pollInterval(schedule)) +
              pollInterval(schedule),
          )
        : botPlanOccurrence({ schedule, nextAt: record.nextAt }, now).nextAt;
    if (!reason && schedule.kind === "event") {
      if (schedule.event === "check_failed") {
        const cursor = Number(record.eventCursor);
        if (record.projectId && Number.isSafeInteger(cursor) && cursor >= 0) {
          const failure = this.store.latestFailure(record.workspaceId, record.projectId, cursor);
          observation = {
            cursor: String(this.store.workspaceCursor(record.workspaceId)),
            trigger: failure ? { event: "check_failed", ...failure } : undefined,
          };
        }
      }
      if (!observation || !record.eventCursor) reason = "event_unavailable";
      else {
        record.eventCursor = observation.cursor;
        if (!observation.trigger) {
          this.store.update({ ...record, nextAt }, at);
          return;
        }
      }
    }
    if (!reason && now - Date.parse(record.nextAt) > 90_000) reason = "missed";
    const isChat = record.mode === "chat";
    if (
      !reason &&
      (this.options.botService.isBusy(record.botId, record.threadId) ||
        (!isChat && this.db.bots.hasActiveRun(record.workspaceId)) ||
        this.store.pending().some((r) => r.botId === record.botId))
    )
      reason = "busy";
    // A busy thread must not turn a one-shot reminder into a repeating timer.
    if (isOneShotChat(record) && reason === "busy") return;
    const receipt: BotAutomationReceipt = {
      id: randomUUID(),
      automationId: id,
      workspaceId: record.workspaceId,
      botId: record.botId,
      ...(record.projectId ? { projectId: record.projectId } : {}),
      threadId: record.threadId,
      startedAt: at,
      scheduledFor: record.nextAt,
      status: reason ? "skipped" : "dispatching",
      reason,
      completedAt: reason ? at : null,
      turnId: reason || isChat ? undefined : randomUUID(),
      trigger: observation?.trigger,
    };
    if (!this.store.register(receipt)) {
      this.store.update({ ...record, nextAt }, at);
      return;
    }
    if (reason) {
      if (isOneShotChat(record) && reason === "missed") this.store.pause(record, reason, at);
      else if (reason === "busy" || reason === "missed")
        this.store.update({ ...record, nextAt }, at);
      else this.store.pause(record, reason, at);
      return;
    }
    const attempts = record.attempts + 1;
    const exhausted = attempts >= record.maxRuns;
    this.store.update(
      {
        ...record,
        attempts,
        // A task may edit the watched file. Adopt its final state on the first
        // idle poll, never launch another task from its own writes.
        eventCursor: observation?.trigger?.event === "file_changed" ? "rebase" : record.eventCursor,
        nextAt,
        status: exhausted ? "exhausted" : "enabled",
        reason: exhausted ? "limit" : null,
      },
      at,
    );
    if (record.delivery === "message") {
      // Commit the approved text and receipt with the claim. Never send a literal
      // reminder to a provider or interpret its contents as another instruction.
      const turnId = randomUUID();
      this.db.bots.append({
        initiatedBy: "automation",
        id: turnId,
        requestId: receipt.id,
        workspaceId: record.workspaceId,
        botId: record.botId,
        threadId: record.threadId,
        projectIds: [],
        question: "⏱ " + record.name,
        answer: record.prompt,
        references: [],
        createdAt: at,
        runId: null,
      });
      this.store.save({ ...receipt, turnId, status: "succeeded", completedAt: at });
      return;
    }
    if (!isChat) {
      // A trace in the original conversation is the handoff anchor. Do not ask a model to
      // generate a second reply, or copy project history into a scheduled instruction.
      this.db.bots.append({
        initiatedBy: "automation",
        id: receipt.turnId!,
        requestId: receipt.id,
        workspaceId: record.workspaceId,
        botId: record.botId,
        threadId: record.threadId,
        projectIds: record.projectId ? [record.projectId] : [],
        question: (observation?.trigger ? "⚡ " : "⏱ ") + record.name,
        answer: observation?.trigger ? JSON.stringify(observation.trigger) : record.nextAt,
        references: [],
        createdAt: at,
        runId: null,
      });
    }
    return { record, receipt };
  }
  private async dispatch(record: BotAutomation, receipt: BotAutomationReceipt) {
    this.inFlight.add(receipt.id);
    let failed = false;
    try {
      if (record.mode === "chat") {
        if (!this.options.botService.ask) throw new Error("BOT_CHAT_UNAVAILABLE");
        await this.options.botService.ask({
          workspaceId: record.workspaceId,
          botId: record.botId,
          threadId: record.threadId,
          requestId: receipt.id,
          question: `⏱ ${record.name}\n${record.prompt}`,
          projectIds: [],
          modelProfile: record.modelProfile,
          initiatedBy: "automation",
        });
      } else {
        await this.options.botService.execute({
          workspaceId: record.workspaceId,
          botId: record.botId,
          projectId: record.projectId!,
          turnId: receipt.turnId!,
          modelProfile: record.modelProfile,
          environment: record.environment,
          prompt: record.prompt,
          confirm: true,
        });
      }
    } catch {
      failed = true;
    } finally {
      this.inFlight.delete(receipt.id);
    }
    if (!this.closed)
      this.db.runInTransaction(() => this.observe(receipt.id, this.options.nowMs(), failed));
  }
  private launch(record: BotAutomation, now: number, observation?: Observation) {
    const claim = this.db.runInTransaction(() => {
      const current = this.store.get(record.id);
      if (!current || current.version !== record.version) return;
      return this.claim(current, now, observation);
    });
    if (claim)
      void this.dispatch(claim.record, claim.receipt).catch(() => {
        // If persisting the outcome failed the next heartbeat will inspect the claim.
      });
  }
  private async probe(record: BotAutomation, now: number, signal?: AbortSignal) {
    this.probing.add(record.id);
    try {
      let observation: Observation | undefined;
      try {
        if (
          this.options.active(Math.max(now, this.options.nowMs())) &&
          this.target(record, true).fingerprint === record.fingerprint &&
          grant(record) === this.store.grant(record.id)
        ) {
          if (
            record.eventCursor === "rebase" &&
            this.store.pending().some((r) => r.automationId === record.id)
          )
            return;
          observation = await this.sample(record);
        }
      } catch {
        // Claim revalidates the grant and pauses on a failed or unsafe observation.
      }
      if (!this.closed && !signal?.aborted)
        this.launch(record, Math.max(now, this.options.nowMs()), observation);
    } finally {
      this.probing.delete(record.id);
    }
  }
  async tick(now: number, signal?: AbortSignal) {
    if (this.closed || signal?.aborted) return;
    this.reconcile(now);
    const probes: BotAutomation[] = [];
    for (const record of this.store.enabled()) {
      if (
        record.schedule.kind === "event" &&
        record.schedule.event !== "check_failed" &&
        record.nextAt <= iso(now)
      ) {
        if (!this.probing.has(record.id)) probes.push(record);
      } else this.launch(record, now);
    }
    // Bound file descriptors and Git subprocesses. Timer and check triggers
    // have already been handled without waiting for filesystem I/O.
    for (const record of probes) {
      if (this.closed || signal?.aborted) return;
      if (this.probing.has(record.id) || this.store.get(record.id)?.version !== record.version)
        continue;
      await this.probe(record, now, signal);
    }
  }
}
export function createBotAutomationRouter(service: BotAutomationService) {
  const api = implement(coreContract.botAutomations);
  return api.router({
    create: api.create.handler(({ input }) => service.create(input)),
    get: api.get.handler(({ input }) => service.get(input)),
    list: api.list.handler(({ input }) => service.list(input)),
    history: api.history.handler(({ input }) => service.history(input)),
    act: api.act.handler(({ input }) => service.act(input)),
  });
}
