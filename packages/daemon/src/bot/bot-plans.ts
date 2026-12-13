import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { implement, ORPCError } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import {
  BotPlanConfigSchema,
  type BotPlan,
  type BotPlanConfig,
  type BotPlanFinding,
  type BotPlanReceipt,
} from "@kipivo/protocol/domain";
import type { BotStorageSlice } from "@kipivo/storage";
import { botPlanOccurrence, mayNotify, nextBotPlanAt } from "./bot-schedule.js";

type Scope = Pick<BotPlan, "workspaceId" | "botId">;
type Target = Scope & { id: string };
type Edit = Target & { version: number };
type Options = {
  storage: Pick<BotStorageSlice, "botPlans" | "bots" | "goals" | "runInTransaction">;
  nowMs: () => number;
  isBusy: (botId: string, threadId: string) => boolean;
  stateDir?: string;
  gate?: (receipt: BotPlanReceipt, active: boolean) => boolean;
};
const iso = (time: number) => new Date(time).toISOString();
const keyOf = (f: BotPlanFinding) => JSON.stringify([f.runId, f.kind, f.approvalId, f.checkId]);

// Inspects only product state. No prompt, source or model access is needed to compose a report.
function findings(
  storage: Pick<BotStorageSlice, "botPlans">,
  { workspaceId, projectId }: Pick<BotPlan, "workspaceId" | "projectId">,
  now: number,
) {
  const { runs, approvals } = storage.botPlans.snapshot(workspaceId, projectId);
  const items: BotPlanFinding[] = [];
  const tasks = new Set<string>();
  for (const run of runs) {
    if (tasks.has(run.taskId)) continue;
    tasks.add(run.taskId);
    if (run.status === "failed") items.push({ kind: "run_failed", runId: run.id, resolved: false });
    if (run.checkStatus === "failed" && run.checkId && run.status !== "merged") {
      items.push({ kind: "check_failed", runId: run.id, checkId: run.checkId, resolved: false });
    }
  }
  for (const a of approvals) {
    if (Date.parse(a.expiresAt) > now) {
      items.push({ kind: "approval", runId: a.runId, approvalId: a.id, resolved: false });
    }
  }
  return new Map(items.map((f) => [keyOf(f), f]));
}

export class BotPlanService {
  private readonly store;
  private readonly leases = { desktop: 0, cli: 0 };
  constructor(private readonly options: Options) {
    this.store = options.storage.botPlans;
  }
  private get storage() {
    return this.options.storage;
  }
  private get now() {
    return this.options.nowMs();
  }
  session(source: keyof BotPlanService["leases"], expiresAt: string | null) {
    this.leases[source] = expiresAt ? Date.parse(expiresAt) : 0;
    return this.active(this.now);
  }
  desktopActive() {
    return this.leases.desktop > this.now;
  }
  active(now: number) {
    if (this.leases.desktop > now) return true;
    // CLI sign-out can remove auth.json without connecting to a running daemon.
    if (this.options.stateDir) {
      try {
        const record = JSON.parse(
          fs.readFileSync(path.join(this.options.stateDir, "auth.json"), "utf8"),
        );
        const dir = this.options.stateDir;
        if (path.basename(path.dirname(dir)) === "users") {
          const owner = createHash("sha256").update(record.user.id).digest("hex");
          if (
            owner !== path.basename(dir) ||
            JSON.parse(fs.readFileSync(path.resolve(dir, "../../active-user.json"), "utf8")) !==
              owner
          )
            return false;
        }
        return (
          typeof record.expiresAt === "string" &&
          typeof record.accessToken === "string" &&
          !!record.accessToken &&
          Date.parse(record.expiresAt) > now
        );
      } catch {
        return false;
      }
    }
    return this.leases.cli > now;
  }
  private bot({ workspaceId, botId }: Scope) {
    const bot = this.storage.bots.get(workspaceId, botId);
    if (!bot) throw new ORPCError("NOT_FOUND");
    return bot;
  }
  private plan(target: Target) {
    const plan = this.store.get(target.id);
    if (!plan || target.workspaceId !== plan.workspaceId || target.botId !== plan.botId)
      throw new ORPCError("NOT_FOUND");
    return plan;
  }
  private invalid(plan: BotPlanConfig) {
    const bot = this.bot(plan);
    if (bot.disabled) return "manual";
    if (!bot.folders.some((f) => f.id === plan.projectId && f.workspaceId === plan.workspaceId))
      return "folder_missing";
    if (!this.storage.bots.threads(bot).some((t) => t.threadId === plan.threadId))
      return "thread_missing";
    if (plan.goalId) {
      const goal = this.storage.goals.get(plan.goalId);
      if (!goal || goal.workspaceId !== plan.workspaceId || goal.state !== "active")
        return "goal_inactive";
    }
    return null;
  }
  private check(plan: BotPlanConfig) {
    if (this.invalid(plan)) throw new ORPCError("BAD_REQUEST");
  }
  preview(schedule: BotPlan["schedule"]) {
    return { nextAt: nextBotPlanAt(schedule, this.now) };
  }
  list(scope: Scope) {
    this.bot(scope);
    return this.store.list(scope);
  }
  create(config: BotPlanConfig) {
    return this.storage.runInTransaction(() => {
      this.check(config);
      const plan = {
        ...config,
        id: randomUUID(),
        version: 1,
        paused: null,
        ...this.preview(config.schedule),
      };
      this.store.insert(plan);
      return plan;
    });
  }
  private edit<T>(target: Edit, fn: (plan: BotPlan) => T) {
    return this.storage.runInTransaction(() => {
      const plan = this.plan(target);
      if (plan.version !== target.version) throw new ORPCError("CONFLICT");
      return fn(plan);
    });
  }
  update(input: Edit & BotPlanConfig & { confirmTarget?: boolean }) {
    return this.edit(input, (plan) => {
      const config = BotPlanConfigSchema.parse(input);
      if (
        (plan.threadId !== input.threadId || plan.projectId !== input.projectId) &&
        !input.confirmTarget
      )
        throw new ORPCError("PRECONDITION_FAILED");
      this.check(config);
      this.store.cancelPending(plan.id, "schedule_changed");
      const same = JSON.stringify(plan.schedule) === JSON.stringify(config.schedule);
      return this.store.update({
        ...plan,
        ...config,
        version: plan.version + 1,
        paused: plan.paused ? "manual" : null,
        nextAt: same ? plan.nextAt : this.preview(config.schedule).nextAt,
      });
    });
  }
  pause(input: Edit) {
    return this.edit(input, (p) => this.store.pause(p, "manual"));
  }
  resume(input: Edit) {
    return this.edit(input, (p) => {
      this.check(p);
      return p.paused
        ? this.store.update({
            ...p,
            ...this.preview(p.schedule),
            paused: null,
            version: p.version + 1,
          })
        : p;
    });
  }
  remove(input: Edit) {
    return this.edit(input, (p) => this.store.remove(p));
  }
  private register(
    plan: BotPlan,
    { key, now, scheduledFor }: { key: string; now: number; scheduledFor?: string },
  ) {
    const existing = this.store.findRequest(plan.id, key);
    if (existing) return existing;
    const overlap = this.store.pending(plan.id).length > 0;
    const receipt: BotPlanReceipt = {
      id: randomUUID(),
      planId: plan.id,
      workspaceId: plan.workspaceId,
      botId: plan.botId,
      threadId: plan.threadId,
      projectId: plan.projectId,
      name: plan.name,
      trigger: scheduledFor ? "scheduled" : "manual",
      scheduledFor: scheduledFor ?? iso(now),
      startedAt: iso(now),
      completedAt: overlap ? iso(now) : null,
      status: overlap ? "skipped" : "pending",
      reason: overlap ? "overlap" : null,
      findings: [],
      notify: false,
      readAt: null,
    };
    this.store.register(receipt, key);
    return receipt;
  }
  run(input: Target & { requestId: string }) {
    const now = this.now;
    if (!this.active(now)) throw new ORPCError("UNAUTHORIZED");
    const receipt = this.storage.runInTransaction(() => {
      const p = this.plan(input);
      if (p.paused) throw new ORPCError("PRECONDITION_FAILED");
      return this.register(p, { key: "manual:" + input.requestId, now });
    });
    if (receipt.status === "pending") this.consume(receipt.id, now);
    return this.store.receipt(receipt.id)!;
  }

  // Commit each unique occurrence together with its next deadline. A crash after this point leaves an independently recoverable pending receipt.
  tick(now: number) {
    if (!this.active(now)) return;
    this.storage.runInTransaction(() => {
      for (const plan of this.store.due(iso(now))) {
        const { nextAt, scheduledFor } = botPlanOccurrence(plan, now);
        this.register(plan, { key: "scheduled:" + scheduledFor, now, scheduledFor });
        this.store.update({ ...plan, nextAt });
      }
    });
    for (const receipt of this.store.pending()) this.consume(receipt.id, now);
  }
  private consume(id: string, now: number) {
    try {
      this.storage.runInTransaction(() => {
        const receipt = this.store.receipt(id);
        if (!receipt || receipt.status !== "pending") return;
        const plan = this.plan({ ...receipt, id: receipt.planId });
        const invalid = plan.paused ?? this.invalid(plan);
        if (invalid) {
          this.store.save({
            ...receipt,
            status: "skipped",
            reason: invalid,
            completedAt: iso(now),
          });
          this.store.pause(plan, invalid);
          return;
        }
        if (this.options.isBusy(plan.botId, plan.threadId)) return;
        const current = findings(this.storage, plan, now);
        for (const previous of this.store.reports(plan, { openProjectId: plan.projectId })) {
          this.refresh(previous, current, now);
          for (const finding of previous.findings) current.delete(keyOf(finding));
        }
        const reported = current.size > 0;
        this.store.save({
          ...receipt,
          findings: [...current.values()],
          completedAt: iso(now),
          status: reported ? "reported" : "quiet",
          reason: reported ? null : "no_change",
          notify: reported && mayNotify(plan, now),
        });
      });
    } catch {
      this.storage.runInTransaction(() => {
        const receipt = this.store.receipt(id);
        if (receipt?.status === "pending")
          this.store.save({
            ...receipt,
            status: "failed",
            reason: "check_error",
            completedAt: iso(now),
          });
      });
    }
  }
  private refresh(r: BotPlanReceipt, current: Map<string, BotPlanFinding>, now: number) {
    if (!r.findings.some((f) => !f.resolved && !current.has(keyOf(f)))) return r;
    const items = r.findings.map((f) => ({ ...f, resolved: f.resolved || !current.has(keyOf(f)) }));
    return this.store.save({
      ...r,
      findings: items,
      readAt: r.readAt ?? (items.every((f) => f.resolved) ? iso(now) : null),
    });
  }
  private projectReports(records: BotPlanReceipt[]) {
    const byProject = new Map<string, ReturnType<typeof findings>>();
    const now = this.now;
    return records.map((r) => {
      if (r.status !== "reported" || r.findings.every((f) => f.resolved)) return r;
      const current = byProject.get(r.projectId) ?? findings(this.storage, r, now);
      byProject.set(r.projectId, current);
      return this.refresh(r, current, now);
    });
  }
  history(input: Target & { before?: string }) {
    return this.storage.runInTransaction(() =>
      this.projectReports(this.store.history(this.plan(input).id, input.before)),
    );
  }
  reports(input: Scope & { threadId?: string; unreadOnly?: boolean; before?: string }) {
    return this.storage.runInTransaction(() => {
      const bot = this.bot(input);
      if (bot.disabled) return [];
      const records = this.store
        .reports(input, input)
        .filter((r) => bot.folders.some((folder) => folder.id === r.projectId));
      return this.projectReports(records).filter((r) => !input.unreadOnly || !r.readAt);
    });
  }
  private claim(r: BotPlanReceipt, now: number, active = false) {
    if (!r.notify || !r.completedAt || Date.parse(r.completedAt) < now - 300_000) return false;
    const plan = this.store.get(r.planId);
    return (
      !!plan &&
      !plan.paused &&
      mayNotify(plan, now) &&
      (this.options.gate?.(r, active) ?? true) &&
      this.store.claimNotification(r.id, iso(now))
    );
  }
  notifications(input: Scope) {
    const now = this.now;
    if (!this.active(now)) return [];
    return this.storage.runInTransaction(() =>
      this.reports({ ...input, unreadOnly: true }).filter((r) => this.claim(r, now)),
    );
  }
  inbox(claim: boolean, active = false) {
    const now = this.now;
    // A CLI lease alone does not authorize the desktop's cross-Bot inbox.
    if (this.leases.desktop <= now) return [];
    return this.storage.runInTransaction(() =>
      this.storage.bots.list().flatMap((bot) => {
        if (bot.disabled) return [];
        const scope = { workspaceId: bot.workspaceId, botId: bot.id };
        return this.reports({ ...scope, unreadOnly: true }).map((r) => ({
          ...scope,
          id: r.id,
          threadId: r.threadId,
          projectId: r.projectId,
          botName: bot.name,
          count: r.findings.filter((f) => !f.resolved).length,
          claimed: claim && this.claim(r, now, active),
        }));
      }),
    );
  }
  read(input: Scope & { receiptId: string }) {
    if (!this.active(this.now)) throw new ORPCError("UNAUTHORIZED");
    return this.storage.runInTransaction(() => {
      const r = this.store.receipt(input.receiptId);
      if (
        !r ||
        r.workspaceId !== input.workspaceId ||
        r.botId !== input.botId ||
        r.status !== "reported" ||
        !this.bot(input).folders.some((f) => f.id === r.projectId) ||
        !this.storage.bots.threads(this.bot(input)).some((thread) => thread.threadId === r.threadId)
      )
        throw new ORPCError("NOT_FOUND");
      const [projected] = this.projectReports([r]);
      return this.store.save({ ...projected!, readAt: r.readAt ?? iso(this.now) });
    });
  }
}

export function createBotPlanRouter(service: BotPlanService) {
  const api = implement(coreContract.botPlans);
  return api.router({
    session: api.session.handler(({ input }) => service.session(input.source, input.expiresAt)),
    preview: api.preview.handler(({ input }) => service.preview(input.schedule)),
    list: api.list.handler(({ input }) => service.list(input)),
    create: api.create.handler(({ input }) => service.create(input)),
    update: api.update.handler(({ input }) => service.update(input)),
    pause: api.pause.handler(({ input }) => service.pause(input)),
    resume: api.resume.handler(({ input }) => service.resume(input)),
    remove: api.remove.handler(({ input }) => service.remove(input)),
    run: api.run.handler(({ input }) => service.run(input)),
    history: api.history.handler(({ input }) => service.history(input)),
    reports: api.reports.handler(({ input }) => service.reports(input)),
    inbox: api.inbox.handler(({ input }) => service.inbox(input.claim, input.active)),
    notifications: api.notifications.handler(({ input }) => service.notifications(input)),
    read: api.read.handler(({ input }) => service.read(input)),
  });
}
