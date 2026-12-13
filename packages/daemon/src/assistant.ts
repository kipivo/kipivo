import { randomUUID } from "node:crypto";
import { implement } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import { assistantPolicy, redactSecrets, type BotService } from "@kipivo/core";
import type {
  AssistantEvent,
  AssistantPolicy,
  AssistantScope,
  AssistantSignal,
  Bot,
  BotPlanReceipt,
} from "@kipivo/protocol/domain";
import type { SqliteStorage } from "@kipivo/storage";
import { AssistantDecision, policyFor, day, choices } from "./assistant-decision.js";
import { goals } from "./assistant-context.js";
import {
  changeMemory,
  visibleKnowledge,
  learningBatch,
  suggest,
  digest,
  owner,
  ensure,
} from "./assistant-memory.js";
import { profileIdentity, type ProviderRegistry } from "./provider-config.js";
import { requestBotModel } from "./bot-model.js";
import { profileToPiModel } from "./pi-harness.js";
import type { BotStudio } from "./bot-studio.js";
import type { ProactiveOrchestrator } from "./proactive.js";
import type { AssistantExecutors } from "./assistant-executors.js";
import { memoryCandidate } from "./bot-library.js";
import { lessonText, sensitiveNote } from "./bot-review.js";
import { withBotErrors } from "./bot-errors.js";

import type { AssistantOperations } from "./assistant-operations.js";
import type { createBotAnswer } from "./bot-answer.js";
type Options = {
  operations: AssistantOperations;
  preview: ReturnType<typeof createBotAnswer>["preview"];
  db: SqliteStorage;
  studio: BotStudio;
  registry: ProviderRegistry;
  service: BotService;
  proactive: ProactiveOrchestrator;
  executors: AssistantExecutors;
  now: () => number;
  active: () => boolean;
  desktop: () => boolean;
};
type EventInput = Pick<
  AssistantEvent,
  "kind" | "source" | "subject" | "runId" | "goalId" | "threadId" | "projectId"
>;
const iso = (now: number) => new Date(now).toISOString();
const stale = 86400000;
const terminal = ["paused", "archived", "completed", "cancelled", "failed", "succeeded"];
const prompts = {
  failure: "Review the latest failed run and propose a fix.",
  approval: "Review the pending approval before continuing.",
  goal: "Review the open steps and propose the next action.",
  inactive: "Check what is blocking this goal and propose a next step.",
  check: "Review the failed check before merging.",
  routine: "Review the scheduled goal update.",
  plugin: "Review the incoming signal.",
  completed: "Review the changes and verification results.",
};
const zhPrompts: typeof prompts = {
  failure: "请查看最近失败的任务，找出原因并提出修复建议。",
  approval: "任务正在等待审批，请核对操作内容。",
  goal: "请回顾尚未完成的待办，提出下一步建议。",
  inactive: "请检查目标停滞的原因，并建议下一步。",
  check: "合并前请查看失败的检查项。",
  routine: "请回顾这次定时检查的进展。",
  plugin: "请核对刚收到的事件。",
  completed: "请复核变更和验证结果。",
};
function noticeKeys(r: BotPlanReceipt) {
  return r.findings
    .filter((f) => !f.resolved)
    .map((f) =>
      digest(
        f.kind === "run_failed" ? "failure" : f.kind === "check_failed" ? "check" : "approval",
        "runner",
        f.approvalId ?? f.checkId ?? f.runId,
      ),
    );
}
export class Assistant {
  private flights = new Map<string, Promise<void>>();
  private stop = new AbortController();
  private decision: AssistantDecision;
  private db: SqliteStorage;
  constructor(private o: Options) {
    this.db = o.db;
    this.decision = new AssistantDecision(o.db, o.registry, o.studio, o.now, o.active);
  }
  async close() {
    this.stop.abort();
    await Promise.allSettled(this.flights.values());
  }
  private current(bot: Bot, p: AssistantPolicy) {
    const b = this.db.bots.get(bot.workspaceId, bot.id);
    return (
      !this.stop.signal.aborted &&
      b &&
      !b.disabled &&
      this.o.active() &&
      p.enabled &&
      policyFor(this.db, b).version === p.version
    );
  }
  private report(input: AssistantScope) {
    const bot = this.o.studio.bot(input),
      db = this.db,
      now = this.o.now();
    const events = this.inboxEvents(bot, policyFor(db, bot));
    const runs = db
      .listRuns(bot.workspaceId)
      .filter((r) => bot.folders.some((f) => f.id === r.projectId));
    const tracked = goals(db, bot);

    const daily = Array.from({ length: 7 }, (_, i) => {
      const date = new Date(now);
      date.setDate(date.getDate() - i);
      const today = day(date.getTime()),
        same = (at: string) => day(Date.parse(at)) === today;
      const rows = runs.filter((r) => same(r.updatedAt));
      date.setHours(0, 0, 0, 0);
      const start = date.toISOString();
      date.setDate(date.getDate() + 1);
      return {
        day: today,
        finished: rows.filter((r) => ["merged", "succeeded"].includes(r.status)).length,
        failed: rows.filter((r) => r.status === "failed" || r.lastCheck?.status === "failed")
          .length,
        pending: rows.filter((r) => r.status === "awaiting_approval").length,
        ...db.assistant.counts(bot, start, date.toISOString()),
      };
    });
    return {
      policy: policyFor(db, bot),
      events,
      insights: visibleKnowledge(db, bot, now),
      goals: tracked,
      sources: this.o.executors.sources,
      calls: db.assistant.get(bot, "calls", day(now))?.count ?? 0,
      profiles: choices(this.o.registry),
      daily,
    };
  }
  private configure(input: AssistantScope, p: AssistantPolicy) {
    const bot = this.o.studio.bot(input),
      db = this.db;
    const before = policyFor(db, bot);
    ensure(
      before.version === p.version &&
        (!p.enabled || p.sources.every((s) => this.o.executors.sources.includes(s))),
    );
    if (p.enabled) {
      ensure(this.o.active());
      if (p.reviewer)
        ensure(
          choices(this.o.registry).some(
            (c) => c.name === p.reviewer?.name && c.revision === p.reviewer.revision && c.ready,
          ),
        );
      ensure(
        p.profile
          ? choices(this.o.registry).some(
              (c) => c.name === p.profile && c.ready && c.revision === p.revision,
            )
          : !p.revision,
      );
    }
    if (
      p.learn &&
      p.enabled &&
      (!(before.enabled && before.learn) || before.revision !== p.revision)
    )
      db.assistant.put(bot, "cursor", "memory", { seq: db.assistant.latestSequence(bot) });
    db.assistant.put(bot, "policy", "settings", { ...p, version: p.version + 1 });
    return this.report(input);
  }
  private record(bot: Bot, input: EventInput, key: string) {
    const id = digest(input.kind, input.source, key),
      store = this.db.assistant;
    const prior = store.get(bot, "event", id);
    if (prior) return prior;
    const event: AssistantEvent = {
      ...input,
      id,
      at: iso(this.o.now()),
      subject: redactSecrets(input.subject).slice(0, 160) || input.kind,
      decision: "wait",
      reason: input.kind,
      suggestion: (policyFor(this.db, bot).language === "zh" ? zhPrompts : prompts)[input.kind],
      read: false,
      via: "pending",
      delivery: "pending",
    };
    store.put(bot, "event", id, event);
    return event;
  }
  private post(input: AssistantSignal) {
    const bot = this.o.studio.bot(input),
      p = policyFor(this.db, bot);
    ensure(
      this.current(bot, p) &&
        p.sources.includes(input.source) &&
        this.o.executors.sources.includes(input.source) &&
        !sensitiveNote.test(input.summary) &&
        redactSecrets(input.summary) === input.summary,
    );
    if (input.goalId) ensure(this.db.getGoal(input.goalId)?.workspaceId === bot.workspaceId);
    const first = !this.db.assistant.get(bot, "event", digest("plugin", input.source, input.nonce));
    const e = this.record(
      bot,
      { kind: "plugin", source: input.source, subject: input.summary, goalId: input.goalId },
      input.nonce,
    );
    ensure(e.subject === input.summary.slice(0, 160) && e.goalId === input.goalId);
    if (first && p.learn) {
      const candidate = memoryCandidate(e.subject);
      if (candidate)
        suggest(this.db, bot, "event", e.id, null, candidate, e.subject, this.o.now(), 0.6);
    }
    return e;
  }
  routines(
    rows: {
      workspaceId: string;
      routineId: string;
      shouldWakeCodingAgent: boolean;
      nextRunAt: string;
    }[],
  ) {
    for (const row of rows) {
      const bot = this.db.getWorkspaceBot(row.workspaceId);
      if (!bot || !this.current(bot, policyFor(this.db, bot))) continue;
      const r = this.db.listRoutines(row.workspaceId).find((r) => r.routineId === row.routineId);
      if (r?.enabled && row.shouldWakeCodingAgent)
        this.record(
          bot,
          { kind: "routine", source: "routine", subject: r.name, goalId: r.goalId ?? undefined },
          digest(r.routineId, row.nextRunAt),
        );
    }
  }
  // Reading the inbox must neither create events nor learn from task results.
  private inspect(bot: Bot, p: AssistantPolicy, collect = true) {
    const db = this.db,
      now = this.o.now(),
      store = db.assistant;
    if (collect) store.prune(bot, now);
    const live = new Set<string>();
    const jobs = db.botJobs.list(bot.workspaceId, bot.id);
    for (const f of bot.folders) {
      const { runs, approvals } = db.botPlans.snapshot(bot.workspaceId, f.id);
      const seen = new Set<string>();
      for (const row of runs) {
        if (seen.has(row.taskId)) continue;
        seen.add(row.taskId);
        if (Date.parse(row.updatedAt) < now - 7 * stale) continue;
        const add = (kind: AssistantEvent["kind"], key: string) => {
          const id = digest(kind, "runner", key);
          live.add(id);
          if (!collect || store.get(bot, "event", id)) return;
          const turn = db.bots.find(bot, "run_id", row.id);
          if (turn && db.bots.archived(bot, turn.threadId)) return;
          const goal = jobs.find((j) => j.steps.some((s) => s.runId === row.id));
          this.record(
            bot,
            {
              kind,
              source: "runner",
              runId: row.id,
              subject: f.name + " · " + row.id,
              projectId: f.id,
              threadId: turn?.threadId,
              goalId: goal?.id,
            },
            key,
          );
          if (p.learn && turn && (kind === "failure" || kind === "completed")) {
            const run = db.getRun(row.id);
            if (!run) return;
            const lesson = lessonText(run.summary ?? "");
            if (lesson && run.summary?.includes(lesson))
              suggest(db, bot, "run", run.id, f.id, lesson, lesson, now, 0.65);
          }
        };
        if (row.status === "failed") add("failure", row.id);
        else if (row.checkStatus === "failed" && row.checkId && row.status !== "merged")
          add("check", row.checkId);
        else if (["succeeded", "merged"].includes(row.status)) add("completed", row.id);
        for (const a of approvals)
          if (a.runId === row.id && Date.parse(a.expiresAt) > now) add("approval", a.id);
      }
    }
    for (const g of goals(db, bot)) {
      if (terminal.includes(g.state) || g.state === "draft") continue;
      const last = db.listGoalProgress(g.id, 1)[0]?.recordedAt ?? g.updatedAt;
      const inactive = now - Math.max(Date.parse(g.updatedAt), Date.parse(last)) >= stale;
      const kind = inactive ? "inactive" : "goal";
      const key = digest(
        g.id,
        g.updatedAt,
        inactive ? day(now) : g.state,
        g.tasks.map((t) => [t.id, t.revision, !!t.dueAt && Date.parse(t.dueAt) <= now]),
      );
      live.add(digest(kind, "goal", key));
      if (collect)
        this.record(
          bot,
          { kind, source: "goal", subject: g.title, goalId: g.id, threadId: g.threadId },
          key,
        );
    }
    return live;
  }
  private valid(bot: Bot, e: AssistantEvent, p: AssistantPolicy, live?: Set<string>) {
    if (e.goalId) {
      const goal = this.db.getGoal(e.goalId);
      if (goal?.workspaceId !== bot.workspaceId || goal.state !== "active") return false;
      const thread = this.db.assistant.get(bot, "goal", e.goalId)?.threadId;
      if (thread && this.db.bots.archived(bot, thread)) return false;
    }
    if (e.threadId && this.db.bots.archived(bot, e.threadId)) return false;
    if (e.kind === "plugin")
      return p.sources.includes(e.source) && this.o.executors.sources.includes(e.source);
    return e.kind === "routine" || !live || live.has(e.id);
  }
  private append(bot: Bot, id: string, answer: string, progress: boolean) {
    const db = this.db,
      goal = db.getGoal(id);
    ensure(goal?.workspaceId === bot.workspaceId && goal.state === "active");
    const threadId = db.assistant.get(bot, "goal", id)?.threadId ?? randomUUID();
    ensure(!db.bots.archived(bot, threadId) && !this.o.service.isBusy(bot.id, threadId));
    const at = iso(this.o.now());
    db.bots.append({
      ...owner(bot),
      id: randomUUID(),
      requestId: randomUUID(),
      threadId,
      question: redactSecrets(goal.title).slice(0, 160),
      answer,
      initiatedBy: "job",
      projectIds: [],
      references: [],
      runId: null,
      createdAt: at,
    });
    db.assistant.put(bot, "goal", id, { threadId });
    if (progress)
      db.insertGoalProgress({
        goalId: id,
        workspaceId: bot.workspaceId,
        progressId: randomUUID(),
        recordedAt: at,
        summary: answer.slice(0, 400),
      });
    return threadId;
  }
  private async process(bot: Bot, p: AssistantPolicy) {
    const db = this.db,
      store = db.assistant,
      now = this.o.now();
    const live = this.inspect(bot, p);
    let remaining = 3;
    for (const event of store.pending(bot)) {
      if (!this.valid(bot, event, p, live) || Date.parse(event.at) < now - stale) {
        store.put(bot, "event", event.id, { ...event, read: true, delivery: "suppressed" });
        continue;
      }
      if (event.via !== "pending" || remaining-- <= 0) continue;
      const e = { ...event };
      const initial = assistantPolicy.initialDecision(e, p);
      e.decision = initial.decision;
      e.via = "rule";
      const urgent = initial.urgent;
      let notify = initial.notify;
      if (e.goalId) {
        const tasks = db
          .listGoalTasks(e.goalId)
          .filter((t) => !["done", "cancelled"].includes(t.state));
        const job = db.botJobs.get(e.goalId);
        if (job?.status === "blocked" || job?.events.at(-1)?.state === "review_due") {
          e.decision = "ask_human";
          notify = true;
          e.reason = job.status;
          e.suggestion =
            p.language === "zh"
              ? "继续前，请检查受阻或待确认的步骤。"
              : "Review the blocked or pending steps before continuing.";
        } else if (tasks.length && !urgent) {
          const task = tasks.sort((a, b) => (a.dueAt ?? "~").localeCompare(b.dueAt ?? "~"))[0]!;
          e.suggestion =
            redactSecrets(task.title).slice(0, 240) + (task.dueAt ? " · " + task.dueAt : "");
          if (task.dueAt && Date.parse(task.dueAt) <= now) notify = true;
        }
      }
      if (p.profile) {
        try {
          const result = await this.decision.decide(bot, p, e, this.stop.signal);
          e.decision = result.action;
          e.reason = result.reason;
          e.suggestion = result.suggestion;
          e.via = "model";
          notify = result.notify;
        } catch {
          e.via = "unavailable";
          if (e.decision === "do") e.decision = "wait";
        }
      }
      if (!this.current(bot, p)) return;
      const pending = store.get(bot, "event", e.id);
      if (!pending || pending.read || !this.valid(bot, e, p)) continue;
      e.review = "rules";
      if (p.reviewer && p.notify && notify && e.decision !== "record" && e.kind !== "approval") {
        try {
          notify = await this.decision.review(bot, p, e, this.stop.signal);
          e.review = notify ? "allow" : "hold";
        } catch {
          notify = false;
          e.review = "unavailable";
        }
      }
      if (!this.current(bot, p)) return;
      const current = store.get(bot, "event", e.id);
      if (
        !current ||
        current.read ||
        !this.valid(
          bot,
          e,
          p,
          p.profile || p.reviewer ? this.inspect(this.o.studio.bot(owner(bot)), p, false) : live,
        )
      )
        continue;
      const linked = e.goalId ? store.get(bot, "goal", e.goalId)?.threadId : undefined;
      const busy = [linked, e.threadId].some((id) => !!id && this.o.service.isBusy(bot.id, id));
      Object.assign(e, assistantPolicy.finalizeDecision(e, p, notify, busy));
      db.runInTransaction(() => {
        if (e.decision === "do" && e.goalId && e.suggestion)
          e.threadId = this.append(bot, e.goalId, e.suggestion, true);
        store.put(bot, "event", e.id, e);
        this.o.operations.match(bot, e);
      });
    }
    if (!p.learn || !this.current(bot, p)) return;
    const { seq, rows } = learningBatch(db, bot);
    for (const r of rows)
      if (r.candidate)
        suggest(db, bot, "turn", r.id, r.project, r.candidate, r.question, now, 0.95);
    if (rows.length)
      await this.decision.learn(bot, p, this.stop.signal).catch(() => {
        /* Rule extraction remains available offline. */
      });
    if (this.current(bot, p) && seq) store.put(bot, "cursor", "memory", { seq });
  }
  private scan(bot: Bot) {
    const p = policyFor(this.db, bot);
    if (!this.current(bot, p)) return Promise.resolve();
    const active = this.flights.get(bot.id);
    if (active) return active;
    const flight = this.process(bot, p).finally(() => this.flights.delete(bot.id));
    this.flights.set(bot.id, flight);
    return flight;
  }
  tick() {
    if (this.stop.signal.aborted || !this.o.active()) return;
    for (const bot of this.db.bots.list())
      void this.scan(bot).catch(() => {
        /* Retry on the next heartbeat. */
      });
  }
  private gate(
    bot: Bot,
    keys: string[],
    focused: boolean,
    preview = false,
  ): AssistantEvent["delivery"] {
    const p = policyFor(this.db, bot),
      now = this.o.now(),
      store = this.db.assistant;
    if (!keys.length || keys.every((id) => store.get(bot, "notice", id))) return "suppressed";
    const delivery = assistantPolicy.noticeDelivery(
      p,
      focused,
      new Date(now).getHours(),
      store.recentNotices(bot, now),
    );
    if (preview || delivery === "deferred") return delivery;
    if (delivery === "in_app") {
      for (const id of keys)
        if (!store.get(bot, "notice", id)) store.put(bot, "notice", id, { at: now });
      return delivery;
    }
    const batch = randomUUID();
    for (const id of keys)
      if (!store.get(bot, "notice", id)) store.put(bot, "notice", id, { at: now, batch });
    return "sent";
  }
  plan(receipt: BotPlanReceipt, focused: boolean) {
    const bot = this.o.studio.bot(receipt);
    if (!policyFor(this.db, bot).enabled) return true;
    const keys = noticeKeys(receipt).filter((id) => {
      const event = this.db.assistant.get(bot, "event", id);
      return (
        !event ||
        (!event.read &&
          !event.remindAt &&
          event.via !== "pending" &&
          ["pending", "deferred"].includes(event.delivery))
      );
    });
    return this.gate(bot, keys, focused) === "sent";
  }
  private digest(active: boolean): "send" | "skip" | "defer" {
    if (!this.o.desktop()) return "defer";
    // The existing daily brief combines all Bots. Honor the strictest participating policy.
    const bots = this.db.bots.list().filter((b) => !b.disabled && policyFor(this.db, b).enabled);
    const key = ["digest-" + day(this.o.now())];
    const decisions = bots.map((b) => this.gate(b, key, active, true));
    if (decisions.includes("in_app") || decisions.includes("suppressed")) return "skip";
    if (decisions.includes("deferred")) return "defer";
    for (const bot of bots) this.gate(bot, key, active);
    return "send";
  }
  private inboxEvents(bot: Bot, p: AssistantPolicy) {
    const events = this.db.assistant.inbox(bot);
    const live = events.some((e) => !e.read && e.kind !== "plugin" && e.kind !== "routine")
      ? this.inspect(bot, p, false)
      : undefined;
    const now = this.o.now();
    for (const e of events) {
      if (e.read) continue;
      if (Date.parse(e.at) + stale <= now || !this.valid(bot, e, p, live)) {
        e.read = true;
        e.delivery = "suppressed";
        delete e.remindAt;
        this.db.assistant.put(bot, "event", e.id, e);
      }
    }
    return events;
  }
  private dismiss(bot: Bot, id: string) {
    const store = this.db.assistant,
      e = store.get(bot, "event", id);
    if (!e) return false;
    store.put(bot, "event", id, { ...e, read: true, delivery: "suppressed", remindAt: undefined });
    return true;
  }
  private notices(claim: boolean, focused: boolean, includeUnclaimed = false) {
    if (!this.o.desktop()) return [];
    const now = this.o.now();
    return this.db.runInTransaction(() =>
      this.db.bots.list().flatMap((bot) => {
        const p = policyFor(this.db, bot);
        if (!this.current(bot, p)) return [];
        const events = this.inboxEvents(bot, p);
        const rank = (e: AssistantEvent) =>
          e.kind === "approval" ? 0 : e.decision === "ask_human" ? 1 : 2;
        return events
          .sort((a, b) => rank(a) - rank(b))
          .flatMap((e) => {
            if (e.read || e.via === "pending" || (e.remindAt && Date.parse(e.remindAt) > now))
              return [];
            let claimed = false;
            if (claim && ["pending", "deferred"].includes(e.delivery)) {
              // A requested reminder is a new delivery. The original still counts against the hourly limit.
              const key = e.remindAt ? digest(e.id, e.remindAt) : e.id;
              e.delivery = this.gate(bot, [key], focused);
              claimed = e.delivery === "sent";
              this.db.assistant.put(bot, "event", e.id, e);
            }
            if (claim && !claimed && !includeUnclaimed) return [];
            return [
              {
                ...owner(bot),
                id: e.id,
                goalId: e.goalId,
                threadId: e.threadId,
                kind: e.kind,
                subject: e.subject,
                botName: bot.name,
                claimed,
              },
            ];
          });
      }),
    );
  }
  router() {
    const api = implement(coreContract.assistant).use(({ next }) => withBotErrors(next));
    const { studio, executors, service, proactive } = this.o;
    const { operations } = this.o;
    const active = (scope: AssistantScope) => {
      ensure(this.o.active());
      return studio.bot(scope);
    };
    return api.router({
      context: api.context.handler(({ input }) => {
        active(input);
        return this.o.preview(service.prepare(input));
      }),
      probeModel: api.probeModel.handler(async ({ input }) => {
        const bot = active(input);
        const registry = this.o.registry;
        const pool = registry.getPoolSnapshot();
        const profile = pool.listProfiles().find((p) => p.name === bot.modelProfile);
        ensure(profile && profileIdentity(profile) === input.modelRevision);
        const secret = registry.resolveApiKeyForProfile(profile);
        if (!secret) return "auth" as const;
        // Exercise the same provider API as a turn, without the conversation or files.
        const context = {
          messages: [
            {
              role: "user" as const,
              content: "Reply exactly KIPIVO_READY.",
              timestamp: this.o.now(),
            },
          ],
        };
        const charge = studio.start(bot, profile, null, "chat", JSON.stringify(context).length);
        try {
          const result = await requestBotModel(
            profileToPiModel(profile),
            context,
            secret,
            AbortSignal.any([this.stop.signal, AbortSignal.timeout(30000)]),
          );
          charge(result.usage, result.answer.length);
          ensure(
            registry.getPoolSnapshot() === pool && active(input).modelProfile === profile.name,
          );
          if (result.error === "BOT_MODEL_AUTH") return "auth" as const;
          if (result.error) return "failed" as const;
          return result.answer === "KIPIVO_READY" ? ("ready" as const) : ("unverified" as const);
        } finally {
          charge();
        }
      }),
      probe: api.probe.handler(({ input }) => executors.probe(active(input), input, service)),
      health: api.health.handler(({ input }) => executors.health(active(input), input.runId)),
      recovery: api.recovery.handler(({ input }) => operations.recovery(active(input))),
      recover: api.recover.handler(({ input }) => operations.recover(active(input), input)),
      workflows: api.workflows.handler(({ input }) => operations.workflows(active(input))),
      saveWorkflow: api.saveWorkflow.handler(({ input }) => operations.save(active(input), input)),
      removeWorkflow: api.removeWorkflow.handler(({ input }) =>
        operations.remove(active(input), input),
      ),
      draftWorkflow: api.draftWorkflow.handler(({ input }) =>
        operations.draft(active(input), input),
      ),
      results: api.results.handler(({ input }) => operations.results(active(input), input.id)),
      report: api.report.handler(({ input }) => this.report(input)),
      configure: api.configure.handler(({ input }) => this.configure(input, input.policy)),
      scan: api.scan.handler(async ({ input }) => {
        const b = studio.bot(input);
        ensure(this.current(b, policyFor(this.db, b)));
        await this.scan(b);
        return this.report(input);
      }),
      post: api.post.handler(({ input }) => this.post(input)),
      dismiss: api.dismiss.handler(({ input }) => this.dismiss(studio.bot(input), input.id)),
      dismissMany: api.dismissMany.handler(({ input }) => {
        const bot = studio.bot(input);
        this.db.runInTransaction(() => {
          for (const id of new Set(input.ids)) {
            const e = this.db.assistant.get(bot, "event", id);
            if (
              e &&
              !e.read &&
              e.via !== "pending" &&
              e.kind !== "approval" &&
              (!e.remindAt || Date.parse(e.remindAt) <= this.o.now())
            )
              this.dismiss(bot, id);
          }
        });
        return this.report(input);
      }),
      snooze: api.snooze.handler(({ input }) => {
        const bot = studio.bot(input),
          p = policyFor(this.db, bot);
        ensure(this.current(bot, p));
        const e = this.inboxEvents(bot, p).find((item) => item.id === input.id);
        ensure(e && !e.read && e.kind !== "approval" && e.via !== "pending");
        const now = this.o.now(),
          until = now + input.minutes * 60000;
        ensure(until < Date.parse(e.at) + stale);
        e.remindAt = input.minutes ? iso(until) : undefined;
        e.delivery =
          input.minutes && p.notify && e.review !== "hold" && e.review !== "unavailable"
            ? "deferred"
            : "in_app";
        this.db.assistant.put(bot, "event", e.id, e);
        return this.report(input);
      }),
      task: api.task.handler(({ input }) => {
        const b = studio.bot(input),
          g = this.db.getGoal(input.goalId);
        ensure(
          g?.workspaceId === b.workspaceId &&
            g.state === "active" &&
            !this.db.botJobs.get(g.goalId),
        );
        const task = this.db.listGoalTasks(g.goalId).find((t) => t.taskId === input.taskId);
        ensure(
          task &&
            task.workspaceId === b.workspaceId &&
            task.revision === input.revision &&
            task.state !== "cancelled",
        );
        this.db.runInTransaction(() => {
          this.db.updateGoalTask({
            ...task,
            state: input.done ? "done" : "open",
            revision: task.revision + 1,
            updatedAt: iso(this.o.now()),
          });
          proactive.recordGoalProgress({
            ...owner(b),
            goalId: g.goalId,
            summary: (input.done ? "✓ " : "↻ ") + redactSecrets(task.title).slice(0, 180),
          });
        });
        return this.report(input);
      }),
      goal: api.goal.handler(({ input }) => {
        const b = studio.bot(input);
        ensure(
          this.db.getGoal(input.goalId)?.workspaceId === b.workspaceId &&
            !this.db.botJobs.get(input.goalId),
        );
        proactive.updateGoal(input.goalId, { state: input.state });
        return this.report(input);
      }),
      advance: api.advance.handler(async ({ input }) => {
        const b = studio.bot(input),
          g = this.db.getGoal(input.goalId);
        ensure(
          this.o.active() &&
            g?.workspaceId === b.workspaceId &&
            g.state === "active" &&
            choices(this.o.registry).some(
              (m) => m.name === b.modelProfile && m.revision === input.modelRevision,
            ),
        );
        const threadId =
          this.db.assistant.get(b, "goal", g.goalId)?.threadId ??
          this.db.runInTransaction(() =>
            this.append(b, g.goalId, redactSecrets(g.description || g.title), false),
          );
        const result = await service.ask({
          ...owner(b),
          threadId,
          projectIds: [],
          requestId: input.requestId,
          question: input.question,
          modelProfile: b.modelProfile,
          modelRevision: input.modelRevision,
        });
        if (
          this.db.getGoal(g.goalId)?.state === "active" &&
          !this.db.assistant.get(b, "cursor", result.id)
        ) {
          this.db.runInTransaction(() => {
            this.db.insertGoalProgress({
              workspaceId: b.workspaceId,
              goalId: g.goalId,
              progressId: randomUUID(),
              summary: result.answer.slice(0, 400),
              recordedAt: result.createdAt,
            });
            this.db.assistant.put(b, "cursor", result.id, { seq: 1 });
          });
        }
        return { threadId };
      }),
      learn: api.learn.handler(({ input }) => {
        this.db.runInTransaction(() =>
          changeMemory(this.db, studio.bot(input), input, this.o.now()),
        );
        return this.report(input);
      }),
      digest: api.digest.handler(({ input }) =>
        this.db.runInTransaction(() => this.digest(input.active)),
      ),
      notices: api.notices.handler(({ input }) =>
        this.notices(input.claim, input.active, input.includeUnclaimed),
      ),
      executors: api.executors.handler(({ input }) => executors.list(studio.bot(input), input)),
      execute: api.execute.handler(({ input }) =>
        executors.execute(studio.bot(input), input, service),
      ),
    });
  }
}
