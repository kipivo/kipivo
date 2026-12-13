import { createHash, randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { redactSecrets } from "@kipivo/core";
import { botMemoryKey, type Bot, type Insight } from "@kipivo/protocol/domain";
import type { SqliteStorage } from "@kipivo/storage";
import { memoryCandidate } from "./bot-library.js";
import { sensitiveNote } from "./bot-review.js";

export function digest(...values: unknown[]) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}
export function ensure(value: unknown): asserts value {
  if (!value) throw new ORPCError("PRECONDITION_FAILED", { message: "BOT_REQUEST_CONFLICT" });
}
const safe = (s: string) => s.length > 0 && !sensitiveNote.test(s) && redactSecrets(s) === s;
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();
export function owner(b: Bot) {
  return { workspaceId: b.workspaceId, botId: b.id };
}
export function knowledge(db: SqliteStorage, b: Bot, now: number) {
  const entries = db.assistant.list(b, "insight", 1000);
  for (const entry of entries) {
    if (entry.expiresAt && Date.parse(entry.expiresAt) <= now && entry.state !== "expired") {
      entry.state = "expired";
      entry.version++;
      db.assistant.put(b, "insight", entry.id, entry);
    }
  }
  return entries.filter((e) => !e.projectId || b.folders.some((f) => f.id === e.projectId));
}
function matches(a: Insight, b: Insight) {
  return (
    a.projectId === b.projectId &&
    a.scope === b.scope &&
    (normalize(a.key) === normalize(b.key) || normalize(a.text) === normalize(b.text))
  );
}

export function visibleKnowledge(db: SqliteStorage, b: Bot, now: number) {
  return [
    ...knowledge(db, b, now),
    ...db.bots
      .list()
      .filter((other) => other.id !== b.id && !other.disabled)
      .flatMap((other) =>
        knowledge(db, other, now).filter((i) => i.scope === "account" && i.state === "accepted"),
      ),
  ];
}
export function recall(
  db: SqliteStorage,
  bot: Bot,
  projects: string[],
  query: string,
  track = true,
) {
  const { context, markUsed } = prepareRecall(db, bot, projects, query);
  if (track) markUsed();
  return context;
}
export function prepareRecall(db: SqliteStorage, bot: Bot, projects: string[], query: string) {
  const now = Date.now();
  const all = db.bots
    .list()
    .filter((b) => !b.disabled)
    .flatMap((b) =>
      knowledge(db, b, now)
        .filter(
          (e) =>
            e.state === "accepted" &&
            (e.scope === "account" ||
              (b.id === bot.id && (!e.projectId || projects.includes(e.projectId)))),
        )
        .map((e) => ({ b, e })),
    );
  const points = (e: Insight) =>
    (e.projectId ? 4 : e.scope === "bot" ? 2 : 0) +
    Number(normalize(query).includes(normalize(e.key)));
  // The manually curated library takes precedence if both surfaces contain the same topic.
  const existing = db.botLibrary.context(bot, projects, query);
  const keys = new Set(existing.flatMap((m) => (m.key ? [normalize(m.key)] : [])));
  const selected = all
    .sort((a, b) => points(b.e) - points(a.e))
    .filter(({ e }) => {
      const key = normalize(e.key);
      if (keys.has(key) || existing.some((m) => normalize(m.text) === normalize(e.text)))
        return false;
      keys.add(key);
      return true;
    })
    .slice(0, 6);
  const reviewedPreferences = selected.map(({ e }) => ({
    key: e.key,
    text: e.text,
    projectId: e.projectId,
  }));
  return {
    context: { approvedMemories: existing, reviewedPreferences },
    markUsed() {
      for (const { b, e } of selected)
        db.assistant.put(b, "insight", e.id, {
          ...e,
          uses: e.uses + 1,
          lastUsed: new Date(now).toISOString(),
        });
    },
  };
}
type Change = {
  action: "save" | "forget" | "accept" | "replace";
  id?: string;
  version?: number;
  replaceId?: string;
  replaceVersion?: number;
  text?: string;
  key?: string;
  scope?: Insight["scope"];
  projectId?: string;
  days?: number;
  confirm: true;
};
export function changeMemory(db: SqliteStorage, b: Bot, c: Change, now: number) {
  const list = visibleKnowledge(db, b, now);
  const origin = (item: Insight) =>
    db.bots.list().find((other) => db.assistant.get(other, "insight", item.id))!;
  const prior = list.find((e) => e.id === c.id);
  ensure(c.confirm);
  if (c.action === "forget") {
    ensure(prior && prior.version === c.version);
    if (prior.source === "turn" && db.botLibrary.candidates(b, prior.sourceId).length)
      db.botLibrary.decide(prior.sourceId, false);
    db.assistant.remove(origin(prior), "insight", prior.id);
    return;
  }
  const manual = c.action === "save";
  if (!manual)
    ensure(prior && prior.version === c.version && ["proposed", "conflict"].includes(prior.state));
  const text = (manual ? c.text : prior?.text)?.trim(),
    key = (manual ? c.key : prior?.key)?.trim();
  ensure(text && key && safe(text) && safe(key));
  const type = manual ? c.scope : prior?.scope;
  ensure(type);
  const projectId = (manual ? c.projectId : prior?.projectId) ?? null;
  ensure(type === "project" ? projectId && b.folders.some((f) => f.id === projectId) : !projectId);
  if (!manual && prior?.source === "turn") {
    const row = db.bots.find(b, "id", prior.sourceId);
    ensure(
      row &&
        !db.bots.archived(b, row.threadId) &&
        row.question.includes(prior.evidence) &&
        db.botLibrary.candidates(b, prior.sourceId).length,
    );
    db.botLibrary.decide(prior.sourceId, true);
  }
  if (!manual && prior?.source === "event") {
    const event = db.assistant.get(b, "event", prior.sourceId);
    ensure(event?.kind === "plugin" && event.subject.includes(prior.evidence));
  }
  if (!manual && prior?.source === "run") {
    const run = db.getRun(prior.sourceId),
      turn = db.bots.find(b, "run_id", prior.sourceId);
    ensure(
      turn &&
        !db.bots.archived(b, turn.threadId) &&
        run?.workspaceId === b.workspaceId &&
        run.projectId === projectId &&
        run.summary?.includes(prior.evidence),
    );
  }
  const item: Insight = {
    id: manual ? randomUUID() : prior!.id,
    key,
    text,
    scope: type,
    projectId,
    source: manual ? "manual" : prior!.source,
    sourceId: manual ? "self" : prior!.sourceId,
    evidence: manual ? text : prior!.evidence,
    confidence: manual ? 1 : prior!.confidence,
    state: "accepted",
    version: manual ? 1 : prior!.version + 1,
    createdAt: new Date(now).toISOString(),
    uses: 0,
    lastUsed: null,
    expiresAt: c.days ? new Date(now + c.days * 86400000).toISOString() : null,
  };
  const conflicts = list.filter((e) => e.state === "accepted" && matches(e, item));
  ensure(conflicts.length <= 1);
  const conflict = conflicts[0];
  if (conflict) {
    ensure(
      (manual || c.action === "replace") &&
        conflict.id === c.replaceId &&
        conflict.version === c.replaceVersion,
    );
    db.assistant.put(origin(conflict), "insight", conflict.id, {
      ...conflict,
      state: "replaced",
      version: conflict.version + 1,
    });
  } else ensure(c.action !== "replace" && !c.replaceId);
  ensure(!manual || knowledge(db, b, now).length < 999);
  db.assistant.put(b, "insight", item.id, item);
}
export function suggest(
  db: SqliteStorage,
  b: Bot,
  source: Insight["source"],
  sourceId: string,
  projectId: string | null,
  text: string,
  evidence: string,
  now: number,
  confidence: number,
  key?: string,
) {
  if (!text || !evidence.includes(text) || text.length > 500 || !safe(evidence) || !safe(text))
    return;
  if (source === "turn" && !db.botLibrary.candidates(b, sourceId).length) return;
  const id = digest(source, sourceId);
  if (db.assistant.get(b, "insight", id)) return;
  const list = knowledge(db, b, now);
  if (
    list.length >= 999 ||
    list.some((e) => e.projectId === projectId && normalize(e.text) === normalize(text))
  )
    return;
  const item: Insight = {
    id,
    key: (key || botMemoryKey(text) || text).slice(0, 80),
    scope: projectId ? "project" : "bot",
    projectId,
    text,
    evidence: text,
    source,
    sourceId,
    confidence,
    state: "proposed",
    uses: 0,
    lastUsed: null,
    createdAt: new Date(now).toISOString(),
    expiresAt: null,
    version: 1,
  };
  if (list.some((e) => e.state === "accepted" && matches(e, item))) item.state = "conflict";
  db.assistant.put(b, "insight", id, item);
}
export function learningBatch(db: SqliteStorage, bot: Bot) {
  const after = db.assistant.get(bot, "cursor", "memory")?.seq ?? 0;
  const rows = db.assistant.turns(bot, after, 8);
  return {
    seq: rows.at(-1)?.seq ?? after,
    rows: rows.flatMap((r) => {
      const projects: string[] = JSON.parse(r.projects);
      if (
        projects.length > 1 ||
        projects.some((id) => !bot.folders.some((f) => f.id === id)) ||
        db.bots.archived(bot, r.threadId) ||
        !safe(r.question)
      )
        return [];
      const project = projects[0] ?? null;
      return [{ ...r, project, candidate: memoryCandidate(r.question, !!project) }];
    }),
  };
}
