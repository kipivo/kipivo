import type { AssistantOptions } from "./assistant-options.js";
import { redactSecrets } from "@kipivo/core";
import type {
  AssistantEvent,
  AssistantPolicy,
  AssistantSignal,
  Bot,
} from "@kipivo/protocol/domain";
import type { RoutineRecord } from "@kipivo/storage";
import { policyFor, day } from "./assistant-decision.js";
import { goals } from "../shared/context-recall.js";
import { suggest, digest, ensure } from "./assistant-memory.js";
import { lessonText, memoryCandidate, sensitiveNote } from "../shared/text-safety.js";

type EventInput = Pick<
  AssistantEvent,
  "kind" | "source" | "subject" | "runId" | "goalId" | "threadId" | "projectId"
>;
const iso = (now: number) => new Date(now).toISOString();
export const stale = 86400000;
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

export class AssistantInbox {
  constructor(
    private readonly o: Pick<AssistantOptions, "studio" | "db" | "executors" | "now" | "active">,
    private readonly signal: AbortSignal,
  ) {}
  private get db() {
    return this.o.db;
  }
  current(bot: Bot, p: AssistantPolicy) {
    const b = this.db.bots.get(bot.workspaceId, bot.id);
    return (
      !this.signal.aborted &&
      b &&
      !b.disabled &&
      this.o.active() &&
      p.enabled &&
      policyFor(this.db, b).version === p.version
    );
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
    store.put(bot, { kind: "event", id, body: event });
    return event;
  }
  post(input: AssistantSignal) {
    const bot = this.o.studio.bot(input),
      p = policyFor(this.db, bot);
    ensure(
      this.current(bot, p) &&
        p.sources.includes(input.source) &&
        this.o.executors.sources.includes(input.source) &&
        !sensitiveNote.test(input.summary) &&
        redactSecrets(input.summary) === input.summary,
    );
    if (input.goalId) ensure(this.db.goals.get(input.goalId)?.workspaceId === bot.workspaceId);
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
        suggest(this.db, bot, {
          source: "event",
          sourceId: e.id,
          projectId: null,
          text: candidate,
          evidence: e.subject,
          now: this.o.now(),
          confidence: 0.6,
        });
    }
    return e;
  }
  recordRoutine(routine: RoutineRecord, nextRunAt: string): undefined {
    const bot = this.db.bots.forWorkspace(routine.workspaceId);
    if (!bot || !this.current(bot, policyFor(this.db, bot))) return;
    this.record(
      bot,
      {
        kind: "routine",
        source: "routine",
        subject: routine.name,
        goalId: routine.goalId ?? undefined,
      },
      digest(routine.routineId, nextRunAt),
    );
  }
  // Reading the inbox must neither create events nor learn from task results.
  inspect(bot: Bot, p: AssistantPolicy, collect = true) {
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
            const run = db.runs.get(row.id);
            if (!run) return;
            const lesson = lessonText(run.summary ?? "");
            if (lesson && run.summary?.includes(lesson))
              suggest(db, bot, {
                source: "run",
                sourceId: run.id,
                projectId: f.id,
                text: lesson,
                evidence: lesson,
                now,
                confidence: 0.65,
              });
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
      const last = db.goals.listProgress(g.id, 1)[0]?.recordedAt ?? g.updatedAt;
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
  valid(
    bot: Bot,
    {
      event: e,
      policy: p,
      live,
    }: { event: AssistantEvent; policy: AssistantPolicy; live?: Set<string> },
  ) {
    if (e.goalId) {
      const goal = this.db.goals.get(e.goalId);
      if (goal?.workspaceId !== bot.workspaceId || goal.state !== "active") return false;
      const thread = this.db.assistant.get(bot, "goal", e.goalId)?.threadId;
      if (thread && this.db.bots.archived(bot, thread)) return false;
    }
    if (e.threadId && this.db.bots.archived(bot, e.threadId)) return false;
    if (e.kind === "plugin")
      return p.sources.includes(e.source) && this.o.executors.sources.includes(e.source);
    return e.kind === "routine" || !live || live.has(e.id);
  }
  events(bot: Bot, p: AssistantPolicy) {
    const events = this.db.assistant.inbox(bot);
    const live = events.some((e) => !e.read && e.kind !== "plugin" && e.kind !== "routine")
      ? this.inspect(bot, p, false)
      : undefined;
    const now = this.o.now();
    for (const e of events) {
      if (e.read) continue;
      if (Date.parse(e.at) + stale <= now || !this.valid(bot, { event: e, policy: p, live })) {
        e.read = true;
        e.delivery = "suppressed";
        delete e.remindAt;
        this.db.assistant.put(bot, { kind: "event", id: e.id, body: e });
      }
    }
    return events;
  }
  dismiss(bot: Bot, id: string) {
    const store = this.db.assistant,
      e = store.get(bot, "event", id);
    if (!e) return false;
    store.put(bot, {
      kind: "event",
      id,
      body: { ...e, read: true, delivery: "suppressed", remindAt: undefined },
    });
    return true;
  }
}
