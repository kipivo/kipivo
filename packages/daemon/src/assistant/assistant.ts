import type { AssistantOptions } from "./assistant-options.js";
import { randomUUID } from "node:crypto";
import { implement } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import { assistantPolicy, redactSecrets } from "@kipivo/core";
import type { AssistantPolicy, AssistantScope, Bot, BotPlanReceipt } from "@kipivo/protocol/domain";
import type { RoutineRecord, AssistantStorageSlice } from "@kipivo/storage";
import { AssistantDecision, policyFor, choices } from "./assistant-decision.js";
import { changeMemory, learningBatch, suggest, owner, ensure } from "./assistant-memory.js";
import { profileIdentity } from "../adapters/provider-config.js";
import { profileToPiModel, requestBotModel } from "../shared/pi-model.js";
import { withBotErrors } from "../shared/bot-errors.js";
import { AssistantInbox, stale } from "./assistant-inbox.js";
import { AssistantNotifications } from "./assistant-notifications.js";
import { AssistantSettings } from "./assistant-settings.js";

const iso = (now: number) => new Date(now).toISOString();

export class Assistant {
  private flights = new Map<string, Promise<void>>();
  private stop = new AbortController();
  private decision: AssistantDecision;
  private db: AssistantStorageSlice;
  private readonly inbox: AssistantInbox;
  private readonly notifications: AssistantNotifications;
  private readonly settings: AssistantSettings;
  constructor(private o: AssistantOptions) {
    this.inbox = new AssistantInbox(o, this.stop.signal);
    this.notifications = new AssistantNotifications(o, this.inbox);
    this.settings = new AssistantSettings(o, this.inbox);
    this.db = o.db;
    this.decision = new AssistantDecision(o);
  }
  async close() {
    this.stop.abort();
    await Promise.allSettled(this.flights.values());
  }

  recordRoutine(routine: RoutineRecord, nextRunAt: string) {
    return this.inbox.recordRoutine(routine, nextRunAt);
  }
  plan(receipt: BotPlanReceipt, focused: boolean) {
    return this.notifications.plan(receipt, focused);
  }
  private append(
    bot: Bot,
    { id, answer, progress }: { id: string; answer: string; progress: boolean },
  ) {
    const db = this.db,
      goal = db.goals.get(id);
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
    db.assistant.put(bot, { kind: "goal", id, body: { threadId } });
    if (progress)
      db.goals.insertProgress({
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
    const live = this.inbox.inspect(bot, p);
    let remaining = 3;
    for (const event of store.pending(bot)) {
      if (
        !this.inbox.valid(bot, { event, policy: p, live }) ||
        Date.parse(event.at) < now - stale
      ) {
        store.put(bot, {
          kind: "event",
          id: event.id,
          body: { ...event, read: true, delivery: "suppressed" },
        });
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
        const tasks = db.goals
          .listTasks(e.goalId)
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
          const result = await this.decision.decide(bot, {
            policy: p,
            event: e,
            signal: this.stop.signal,
          });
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
      if (!this.inbox.current(bot, p)) return;
      const pending = store.get(bot, "event", e.id);
      if (!pending || pending.read || !this.inbox.valid(bot, { event: e, policy: p })) continue;
      e.review = "rules";
      if (p.reviewer && p.notify && notify && e.decision !== "record" && e.kind !== "approval") {
        try {
          notify = await this.decision.review(bot, {
            policy: p,
            event: e,
            signal: this.stop.signal,
          });
          e.review = notify ? "allow" : "hold";
        } catch {
          notify = false;
          e.review = "unavailable";
        }
      }
      if (!this.inbox.current(bot, p)) return;
      const current = store.get(bot, "event", e.id);
      if (
        !current ||
        current.read ||
        !this.inbox.valid(bot, {
          event: e,
          policy: p,
          live:
            p.profile || p.reviewer
              ? this.inbox.inspect(this.o.studio.bot(owner(bot)), p, false)
              : live,
        })
      )
        continue;
      const linked = e.goalId ? store.get(bot, "goal", e.goalId)?.threadId : undefined;
      const busy = [linked, e.threadId].some((id) => !!id && this.o.service.isBusy(bot.id, id));
      Object.assign(e, assistantPolicy.finalizeDecision(e, p, { notify, busy }));
      db.runInTransaction(() => {
        if (e.decision === "do" && e.goalId && e.suggestion)
          e.threadId = this.append(bot, { id: e.goalId, answer: e.suggestion, progress: true });
        store.put(bot, { kind: "event", id: e.id, body: e });
        this.o.operations.match(bot, e);
      });
    }
    if (!p.learn || !this.inbox.current(bot, p)) return;
    const { seq, rows } = learningBatch(db, bot);
    for (const r of rows)
      if (r.candidate)
        suggest(db, bot, {
          source: "turn",
          sourceId: r.id,
          projectId: r.project,
          text: r.candidate,
          evidence: r.question,
          now,
          confidence: 0.95,
        });
    if (rows.length)
      await this.decision.learn(bot, p, this.stop.signal).catch(() => {
        /* Rule extraction remains available offline. */
      });
    if (this.inbox.current(bot, p) && seq)
      store.put(bot, { kind: "cursor", id: "memory", body: { seq } });
  }
  private scan(bot: Bot) {
    const p = policyFor(this.db, bot);
    if (!this.inbox.current(bot, p)) return Promise.resolve();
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
        const charge = studio.start(bot, profile, {
          projectId: null,
          kind: "chat",
          chars: JSON.stringify(context).length,
        });
        try {
          const result = await requestBotModel(profileToPiModel(profile), {
            context,
            apiKey: secret,
            signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(30000)]),
          });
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
      report: api.report.handler(({ input }) => this.settings.report(input)),
      configure: api.configure.handler(({ input }) => this.settings.configure(input, input.policy)),
      scan: api.scan.handler(async ({ input }) => {
        const b = studio.bot(input);
        ensure(this.inbox.current(b, policyFor(this.db, b)));
        await this.scan(b);
        return this.settings.report(input);
      }),
      post: api.post.handler(({ input }) => this.inbox.post(input)),
      dismiss: api.dismiss.handler(({ input }) => this.inbox.dismiss(studio.bot(input), input.id)),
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
              this.inbox.dismiss(bot, id);
          }
        });
        return this.settings.report(input);
      }),
      snooze: api.snooze.handler(({ input }) => {
        const bot = studio.bot(input),
          p = policyFor(this.db, bot);
        ensure(this.inbox.current(bot, p));
        const e = this.inbox.events(bot, p).find((item) => item.id === input.id);
        ensure(e && !e.read && e.kind !== "approval" && e.via !== "pending");
        const now = this.o.now(),
          until = now + input.minutes * 60000;
        ensure(until < Date.parse(e.at) + stale);
        e.remindAt = input.minutes ? iso(until) : undefined;
        e.delivery =
          input.minutes && p.notify && e.review !== "hold" && e.review !== "unavailable"
            ? "deferred"
            : "in_app";
        this.db.assistant.put(bot, { kind: "event", id: e.id, body: e });
        return this.settings.report(input);
      }),
      task: api.task.handler(({ input }) => {
        const b = studio.bot(input),
          g = this.db.goals.get(input.goalId);
        ensure(
          g?.workspaceId === b.workspaceId &&
            g.state === "active" &&
            !this.db.botJobs.get(g.goalId),
        );
        const task = this.db.goals.listTasks(g.goalId).find((t) => t.taskId === input.taskId);
        ensure(
          task &&
            task.workspaceId === b.workspaceId &&
            task.revision === input.revision &&
            task.state !== "cancelled",
        );
        this.db.runInTransaction(() => {
          this.db.goals.updateTask({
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
        return this.settings.report(input);
      }),
      goal: api.goal.handler(({ input }) => {
        const b = studio.bot(input);
        ensure(
          this.db.goals.get(input.goalId)?.workspaceId === b.workspaceId &&
            !this.db.botJobs.get(input.goalId),
        );
        proactive.updateGoal(input.goalId, { state: input.state });
        return this.settings.report(input);
      }),
      advance: api.advance.handler(async ({ input }) => {
        const b = studio.bot(input),
          g = this.db.goals.get(input.goalId);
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
            this.append(b, {
              id: g.goalId,
              answer: redactSecrets(g.description || g.title),
              progress: false,
            }),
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
          this.db.goals.get(g.goalId)?.state === "active" &&
          !this.db.assistant.get(b, "cursor", result.id)
        ) {
          this.db.runInTransaction(() => {
            this.db.goals.insertProgress({
              workspaceId: b.workspaceId,
              goalId: g.goalId,
              progressId: randomUUID(),
              summary: result.answer.slice(0, 400),
              recordedAt: result.createdAt,
            });
            this.db.assistant.put(b, { kind: "cursor", id: result.id, body: { seq: 1 } });
          });
        }
        return { threadId };
      }),
      learn: api.learn.handler(({ input }) => {
        this.db.runInTransaction(() =>
          changeMemory(this.db, studio.bot(input), { change: input, now: this.o.now() }),
        );
        return this.settings.report(input);
      }),
      digest: api.digest.handler(({ input }) =>
        this.db.runInTransaction(() => this.notifications.digest(input.active)),
      ),
      notices: api.notices.handler(({ input }) =>
        this.notifications.notices(input.claim, input.active, input.includeUnclaimed),
      ),
      executors: api.executors.handler(({ input }) => executors.list(studio.bot(input), input)),
      execute: api.execute.handler(({ input }) =>
        executors.execute(studio.bot(input), input, service),
      ),
    });
  }
}
