import type { DatabaseSync } from "node:sqlite";
import { encodeVector, semanticRank } from "./bot-knowledge-vector.js";
import { BOT_KNOWLEDGE_RELATIONS_SQL, KnowledgeRelations } from "./bot-knowledge-relations.js";
import type { KnowledgeIndex, KnowledgeMode } from "@kipivo/protocol/domain";
import { createHash } from "node:crypto";

export const BOT_KNOWLEDGE_SQL = `
CREATE TABLE IF NOT EXISTS bot_knowledge(
 project_id TEXT PRIMARY KEY REFERENCES bot_folders(project_id) ON DELETE CASCADE,
 generation TEXT NOT NULL, indexed_at TEXT NOT NULL, revision TEXT NOT NULL,
 files INTEGER NOT NULL, chunks INTEGER NOT NULL, truncated INTEGER NOT NULL,
 folder_identity TEXT NOT NULL, checked_at TEXT NOT NULL, next_check_at TEXT, paused_reason TEXT
);
CREATE INDEX IF NOT EXISTS bot_knowledge_due ON bot_knowledge(next_check_at) WHERE next_check_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS bot_knowledge_chunks(
 id INTEGER PRIMARY KEY,
 project_id TEXT NOT NULL REFERENCES bot_knowledge(project_id) ON DELETE CASCADE,
 path TEXT NOT NULL, line INTEGER NOT NULL, revision TEXT NOT NULL, text_hash TEXT NOT NULL, vector BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_knowledge_project ON bot_knowledge_chunks(project_id);
CREATE VIRTUAL TABLE IF NOT EXISTS bot_knowledge_fts USING fts5(terms,content='',contentless_delete=1);
CREATE TRIGGER IF NOT EXISTS bot_knowledge_delete AFTER DELETE ON bot_knowledge_chunks
 BEGIN DELETE FROM bot_knowledge_fts WHERE rowid=old.id; END;
${BOT_KNOWLEDGE_RELATIONS_SQL}
`;

type Chunk = { path: string; line: number; revision: string; text: string };
type Candidate = Omit<Chunk, "text"> & { textHash: string };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

// Index only tokens, not source text. Split identifiers and Han bigrams for bilingual queries.
function tokens(value: string, limit: number, mode: "index" | "query") {
  const terms = new Set<string>();
  for (const token of value.normalize("NFKC").match(/[\p{Script=Han}]+|[A-Za-z0-9]+/gu) ?? []) {
    if (terms.size >= limit) break;
    if (/^\p{Script=Han}/u.test(token)) {
      const chars = Array.from(token);
      for (let i = 1; i < chars.length && terms.size < limit; i++)
        terms.add(chars[i - 1]! + chars[i]!);
    } else {
      if (token.length >= 2 && token.length <= 96) terms.add(token.toLowerCase());
      // Index individual words for partial searches, but keep a queried identifier
      // intact so demoWatchTest does not match every chunk in demo.ts.
      if (mode === "query") continue;
      for (const part of token.split(/(?<=[a-z0-9])(?=[A-Z])/)) {
        if (part.length >= 2 && part.length <= 64) terms.add(part.toLowerCase());
        if (terms.size >= limit) break;
      }
    }
  }
  return [...terms].map((term) => hash(term).slice(0, 24));
}

export class BotKnowledgeStore {
  readonly relations: KnowledgeRelations;
  constructor(private readonly db: DatabaseSync) {
    this.relations = new KnowledgeRelations(db);
  }
  list(bot: { workspaceId: string; id: string }): KnowledgeIndex[] {
    return this.db
      .prepare(`SELECT k.project_id AS projectId,indexed_at AS indexedAt,revision,files,chunks,truncated,
    checked_at AS checkedAt,next_check_at AS nextCheckAt,paused_reason AS pausedReason
    FROM bot_knowledge k JOIN bot_folders f ON k.project_id=f.project_id
    WHERE f.workspace_id=:workspaceId AND f.bot_id=:botId ORDER BY f.rowid`)
      .all({ workspaceId: bot.workspaceId, botId: bot.id })
      .map((row) => ({ ...row, truncated: !!row.truncated })) as KnowledgeIndex[];
  }
  state(projectId: string) {
    return this.db
      .prepare(`SELECT generation,folder_identity AS identity,next_check_at AS nextCheckAt,revision,truncated
    FROM bot_knowledge WHERE project_id=?`)
      .get(projectId) as
      | {
          generation: string;
          identity: string;
          nextCheckAt: string | null;
          revision: string;
          truncated: number;
        }
      | undefined;
  }
  due(now: string, limit: number) {
    return this.db
      .prepare(`SELECT k.project_id AS projectId, f.workspace_id AS workspaceId,f.bot_id AS botId,k.generation
      FROM bot_knowledge k JOIN bot_folders f ON f.project_id=k.project_id
      WHERE k.next_check_at<=:now ORDER BY k.next_check_at,k.project_id LIMIT :limit`)
      .all({ now, limit }) as {
      projectId: string;
      workspaceId: string;
      botId: string;
      generation: string;
    }[];
  }
  configure(projectId: string, generation: string, next: string | null) {
    this.db
      .prepare(
        "UPDATE bot_knowledge SET generation=:generation,next_check_at=:next,paused_reason=NULL WHERE project_id=:projectId",
      )
      .run({ generation, next, projectId });
  }
  checked({
    projectId,
    generation,
    at,
    next,
  }: {
    projectId: string;
    generation: string;
    at: string;
    next: string;
  }) {
    this.db
      .prepare(
        "UPDATE bot_knowledge SET checked_at=:at,next_check_at=:next WHERE project_id=:projectId AND generation=:generation",
      )
      .run({ at, next, projectId, generation });
  }
  pause(
    projectId: string,
    generation: string,
    reason: NonNullable<KnowledgeIndex["pausedReason"]>,
  ) {
    this.db
      .prepare(
        "UPDATE bot_knowledge SET paused_reason=:reason,next_check_at=NULL WHERE project_id=:projectId AND generation=:generation",
      )
      .run({ reason, projectId, generation });
  }
  pauseBot(bot: { workspaceId: string; id: string }) {
    this.db
      .prepare(`UPDATE bot_knowledge SET paused_reason='bot_disabled',next_check_at=NULL
      WHERE next_check_at IS NOT NULL AND project_id IN (SELECT project_id FROM bot_folders WHERE workspace_id=:workspaceId AND bot_id=:botId)`)
      .run({ workspaceId: bot.workspaceId, botId: bot.id });
  }
  generation(projectId: string) {
    return this.db.prepare("SELECT generation FROM bot_knowledge WHERE project_id=?").get(projectId)
      ?.generation;
  }
  clear(projectId: string) {
    return !!this.db.prepare("DELETE FROM bot_knowledge WHERE project_id=?").run(projectId).changes;
  }
  // Keep unchanged postings. A new Git commit can change every citation's revision
  // without changing its path, line or text. The caller owns the transaction.
  replace(
    index: KnowledgeIndex,
    {
      generation,
      identity,
      chunks,
    }: { generation: string; identity: string; chunks: readonly Chunk[] },
  ) {
    this.db
      .prepare(`INSERT INTO bot_knowledge(project_id,generation,indexed_at,revision,files,chunks,truncated,folder_identity,checked_at,next_check_at,paused_reason)
       VALUES(:projectId,:generation,:indexedAt,:revision,:files,:chunks,:truncated,:identity,:checkedAt,:nextCheckAt,NULL) ON CONFLICT(project_id) DO UPDATE SET generation=excluded.generation,
       indexed_at=excluded.indexed_at,revision=excluded.revision,files=excluded.files,chunks=excluded.chunks,
       truncated=excluded.truncated,folder_identity=excluded.folder_identity,checked_at=excluded.checked_at,
       next_check_at=excluded.next_check_at,paused_reason=NULL`)
      .run({
        projectId: index.projectId,
        generation,
        indexedAt: index.indexedAt,
        revision: index.revision,
        files: index.files,
        chunks: index.chunks,
        truncated: Number(index.truncated),
        identity,
        checkedAt: index.checkedAt,
        nextCheckAt: index.nextCheckAt,
      });
    const old = this.db
      .prepare(
        "SELECT id,path,line,text_hash,revision FROM bot_knowledge_chunks WHERE project_id=?",
      )
      .all(index.projectId);
    const key = (path: string, line: number) => JSON.stringify([path, line]);
    const existing = new Map(old.map((row) => [key(String(row.path), Number(row.line)), row]));
    const remove = this.db.prepare("DELETE FROM bot_knowledge_chunks WHERE id=?");
    const update = this.db.prepare(
      "UPDATE bot_knowledge_chunks SET revision=:revision WHERE id=:priorId",
    );
    const insert = this.db.prepare(
      "INSERT INTO bot_knowledge_chunks(project_id,path,line,revision,text_hash,vector) VALUES(:projectId,:path,:line,:revision,:digest,:vector)",
    );
    const post = this.db.prepare("INSERT INTO bot_knowledge_fts(rowid,terms) VALUES(:id,:terms)");
    for (const chunk of chunks) {
      const ref = key(chunk.path, chunk.line);
      const prior = existing.get(ref);
      const digest = hash(chunk.text);
      if (prior) {
        existing.delete(ref);
        if (prior.text_hash === digest) {
          if (prior.revision !== chunk.revision)
            update.run({ revision: chunk.revision, priorId: prior.id! });
          continue;
        }
        remove.run(prior.id!);
      }
      const value = chunk.text + " " + chunk.path;
      const terms = tokens(value, 160, "index");
      const id = insert.run({
        projectId: index.projectId,
        path: chunk.path,
        line: chunk.line,
        revision: chunk.revision,
        digest,
        vector: encodeVector(value, terms),
      }).lastInsertRowid;
      post.run({ id, terms: terms.join(" ") });
    }
    for (const row of existing.values()) remove.run(row.id!);
  }
  private keywords(projectId: string, query: string, limit: number) {
    const terms = tokens(query, 24, "query");
    if (!terms.length) return [];
    // Only generated hex tokens can reach the FTS grammar.
    return this.db
      .prepare(`SELECT c.path,c.line,c.revision,c.text_hash AS textHash FROM bot_knowledge_fts
   JOIN bot_knowledge_chunks c ON c.id=bot_knowledge_fts.rowid
   WHERE bot_knowledge_fts MATCH :terms AND c.project_id=:projectId ORDER BY rank,c.id LIMIT :limit`)
      .all({ terms: terms.join(" OR "), projectId, limit }) as Candidate[];
  }

  candidates(
    projectId: string,
    { query, limit, mode = "keyword" }: { query: string; limit: number; mode?: KnowledgeMode },
  ): Candidate[] {
    if (mode === "keyword") return this.keywords(projectId, query, limit);
    const rows = this.db
      .prepare(
        "SELECT path,line,revision,text_hash AS textHash,vector FROM bot_knowledge_chunks WHERE project_id=? ORDER BY id LIMIT 1200",
      )
      .all(projectId) as (Candidate & { vector: Uint8Array })[];
    const ranked = semanticRank(encodeVector(query, tokens(query, 24, "query")), rows)
      .slice(0, limit)
      .map(({ path, line, revision, textHash }) => ({ path, line, revision, textHash }));
    if (mode === "semantic") return ranked;
    // Reciprocal rank fusion keeps exact hits competitive without comparing
    // raw FTS5 BM25 scores with cosine similarities.
    const merged = new Map<string, { item: Candidate; score: number }>();
    for (const list of [this.keywords(projectId, query, limit), ranked]) {
      list.forEach((item, i) => {
        const key = JSON.stringify([item.path, item.line]);
        merged.set(key, { item, score: (merged.get(key)?.score ?? 0) + 1 / (10 + i) });
      });
    }
    return [...merged.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ item }) => item);
  }
}
