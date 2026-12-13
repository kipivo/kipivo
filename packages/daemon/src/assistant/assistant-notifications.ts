import type { AssistantOptions } from "./assistant-options.js";
import { randomUUID } from "node:crypto";
import { assistantPolicy } from "@kipivo/core";
import type { AssistantEvent, Bot, BotPlanReceipt } from "@kipivo/protocol/domain";
import { policyFor, day } from "./assistant-decision.js";
import { digest, owner } from "./assistant-memory.js";
import type { AssistantInbox } from "./assistant-inbox.js";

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

export class AssistantNotifications {
  constructor(
    private readonly o: Pick<AssistantOptions, "studio" | "db" | "now" | "desktop">,
    private readonly inbox: AssistantInbox,
  ) {}
  private get db() {
    return this.o.db;
  }
  private gate(
    bot: Bot,
    { keys, focused, preview = false }: { keys: string[]; focused: boolean; preview?: boolean },
  ): AssistantEvent["delivery"] {
    const p = policyFor(this.db, bot),
      now = this.o.now(),
      store = this.db.assistant;
    if (!keys.length || keys.every((id) => store.get(bot, "notice", id))) return "suppressed";
    const delivery = assistantPolicy.noticeDelivery(p, {
      focused,
      localHour: new Date(now).getHours(),
      recent: store.recentNotices(bot, now),
    });
    if (preview || delivery === "deferred") return delivery;
    if (delivery === "in_app") {
      for (const id of keys)
        if (!store.get(bot, "notice", id))
          store.put(bot, { kind: "notice", id, body: { at: now } });
      return delivery;
    }
    const batch = randomUUID();
    for (const id of keys)
      if (!store.get(bot, "notice", id))
        store.put(bot, { kind: "notice", id, body: { at: now, batch } });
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
    return this.gate(bot, { keys, focused }) === "sent";
  }
  digest(active: boolean): "send" | "skip" | "defer" {
    if (!this.o.desktop()) return "defer";
    // The existing daily brief combines all Bots. Honor the strictest participating policy.
    const bots = this.db.bots.list().filter((b) => !b.disabled && policyFor(this.db, b).enabled);
    const key = ["digest-" + day(this.o.now())];
    const decisions = bots.map((b) => this.gate(b, { keys: key, focused: active, preview: true }));
    if (decisions.includes("in_app") || decisions.includes("suppressed")) return "skip";
    if (decisions.includes("deferred")) return "defer";
    for (const bot of bots) this.gate(bot, { keys: key, focused: active });
    return "send";
  }
  notices(claim: boolean, focused: boolean, includeUnclaimed = false) {
    if (!this.o.desktop()) return [];
    const now = this.o.now();
    return this.db.runInTransaction(() =>
      this.db.bots.list().flatMap((bot) => {
        const p = policyFor(this.db, bot);
        if (!this.inbox.current(bot, p)) return [];
        const events = this.inbox.events(bot, p);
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
              e.delivery = this.gate(bot, { keys: [key], focused });
              claimed = e.delivery === "sent";
              this.db.assistant.put(bot, { kind: "event", id: e.id, body: e });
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
}
