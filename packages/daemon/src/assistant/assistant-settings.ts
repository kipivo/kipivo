import type { AssistantOptions } from "./assistant-options.js";
import type { AssistantPolicy, AssistantScope } from "@kipivo/protocol/domain";
import { policyFor, day, choices } from "./assistant-decision.js";
import { goals } from "../shared/context-recall.js";
import { visibleKnowledge, ensure } from "./assistant-memory.js";
import type { AssistantInbox } from "./assistant-inbox.js";

export class AssistantSettings {
  constructor(
    private readonly o: Pick<
      AssistantOptions,
      "studio" | "db" | "now" | "executors" | "registry" | "active"
    >,
    private readonly inbox: AssistantInbox,
  ) {}
  private get db() {
    return this.o.db;
  }
  report(input: AssistantScope) {
    const bot = this.o.studio.bot(input),
      db = this.db,
      now = this.o.now();
    const events = this.inbox.events(bot, policyFor(db, bot));
    const runs = db.runs
      .list(bot.workspaceId)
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
  configure(input: AssistantScope, p: AssistantPolicy) {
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
      db.assistant.put(bot, {
        kind: "cursor",
        id: "memory",
        body: { seq: db.assistant.latestSequence(bot) },
      });
    db.assistant.put(bot, {
      kind: "policy",
      id: "settings",
      body: { ...p, version: p.version + 1 },
    });
    return this.report(input);
  }
}
