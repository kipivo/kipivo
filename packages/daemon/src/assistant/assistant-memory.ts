import { randomUUID } from "node:crypto";
import { redactSecrets } from "@kipivo/core";
import { botMemoryKey, type Bot, type Insight } from "@kipivo/protocol/domain";
import type { AssistantStorageSlice } from "@kipivo/storage";
import { knowledge, visibleKnowledge } from "../shared/context-recall.js";
import { digest, ensure, memoryCandidate, sensitiveNote } from "../shared/text-safety.js";

export { digest, ensure, owner } from "../shared/text-safety.js";
export { knowledge, prepareRecall, recall, visibleKnowledge } from "../shared/context-recall.js";

const safe = (s: string) => s.length > 0 && !sensitiveNote.test(s) && redactSecrets(s) === s;
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();

function matches(a: Insight, b: Insight) {
  return (
    a.projectId === b.projectId &&
    a.scope === b.scope &&
    (normalize(a.key) === normalize(b.key) || normalize(a.text) === normalize(b.text))
  );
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
export function changeMemory(
  db: Pick<AssistantStorageSlice, "assistant" | "bots" | "botLibrary" | "runs">,
  b: Bot,
  { change: c, now }: { change: Change; now: number },
) {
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
    const run = db.runs.get(prior.sourceId),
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
    db.assistant.put(origin(conflict), {
      kind: "insight",
      id: conflict.id,
      body: {
        ...conflict,
        state: "replaced",
        version: conflict.version + 1,
      },
    });
  } else ensure(c.action !== "replace" && !c.replaceId);
  ensure(!manual || knowledge(db, b, now).length < 999);
  db.assistant.put(b, { kind: "insight", id: item.id, body: item });
}
type InsightSuggestion = {
  sourceId: string;
  text: string;
  evidence: string;
  now: number;
  confidence: number;
  key?: string;
} & (
  | { source: "event"; projectId: null }
  | { source: "run"; projectId: string }
  | { source: "turn"; projectId: string | null }
);

export function suggest(
  db: Pick<AssistantStorageSlice, "assistant" | "botLibrary">,
  b: Bot,
  { source, sourceId, projectId, text, evidence, now, confidence, key }: InsightSuggestion,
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
  db.assistant.put(b, { kind: "insight", id, body: item });
}
export function learningBatch(db: Pick<AssistantStorageSlice, "assistant" | "bots">, bot: Bot) {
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
