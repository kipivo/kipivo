import type { DatabaseSync } from "node:sqlite";
import type { KnowledgeIndex } from "@kipivo/protocol/domain";
import { createHash } from "node:crypto";

export const BOT_KNOWLEDGE_SQL = `
CREATE TABLE IF NOT EXISTS bot_knowledge(
 project_id TEXT PRIMARY KEY REFERENCES bot_folders(project_id) ON DELETE CASCADE,
 generation TEXT NOT NULL, indexed_at TEXT NOT NULL, revision TEXT NOT NULL,
 files INTEGER NOT NULL, chunks INTEGER NOT NULL, truncated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_knowledge_chunks(
 id INTEGER PRIMARY KEY,
 project_id TEXT NOT NULL REFERENCES bot_knowledge(project_id) ON DELETE CASCADE,
 path TEXT NOT NULL, line INTEGER NOT NULL, revision TEXT NOT NULL, text_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_knowledge_project ON bot_knowledge_chunks(project_id);
CREATE VIRTUAL TABLE IF NOT EXISTS bot_knowledge_fts USING fts5(terms,content='',contentless_delete=1);
CREATE TRIGGER IF NOT EXISTS bot_knowledge_delete AFTER DELETE ON bot_knowledge_chunks
 BEGIN DELETE FROM bot_knowledge_fts WHERE rowid=old.id; END;
`;

type Chunk = { path: string; line: number; revision: string; text: string };
type Candidate = Omit<Chunk, "text"> & { textHash: string };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

// Index only tokens, not source text. Split identifiers and Han bigrams for bilingual queries.
function tokens(value: string, limit: number) {
  const terms = new Set<string>();
  for (const token of value.normalize("NFKC").match(/[\p{Script=Han}]+|[A-Za-z0-9]+/gu) ?? []) {
    if (terms.size >= limit) break;
    if (/^\p{Script=Han}/u.test(token)) {
      const chars = Array.from(token);
      for (let i = 1; i < chars.length && terms.size < limit; i++)
        terms.add(chars[i - 1]! + chars[i]!);
    } else {
      if (token.length >= 2 && token.length <= 96) terms.add(token.toLowerCase());
      for (const part of token.split(/(?<=[a-z0-9])(?=[A-Z])/)) {
        if (part.length >= 2 && part.length <= 64) terms.add(part.toLowerCase());
        if (terms.size >= limit) break;
      }
    }
  }
  return [...terms].map((term) => hash(term).slice(0, 24));
}

export class BotKnowledgeStore {
  constructor(private readonly db: DatabaseSync) {}
  list(bot: { workspaceId: string; id: string }): KnowledgeIndex[] {
    return this.db
      .prepare(`SELECT k.project_id AS projectId,indexed_at AS indexedAt,revision,files,chunks,truncated
    FROM bot_knowledge k JOIN bot_folders f ON k.project_id=f.project_id
    WHERE f.workspace_id=? AND f.bot_id=? ORDER BY f.rowid`)
      .all(bot.workspaceId, bot.id)
      .map((row) => ({ ...row, truncated: !!row.truncated })) as KnowledgeIndex[];
  }
  generation(projectId: string) {
    return this.db.prepare("SELECT generation FROM bot_knowledge WHERE project_id=?").get(projectId)
      ?.generation;
  }
  clear(projectId: string) {
    return !!this.db.prepare("DELETE FROM bot_knowledge WHERE project_id=?").run(projectId).changes;
  }
  // Caller replaces the old index and its FTS rows in one SQLite transaction.
  replace(index: KnowledgeIndex, generation: string, chunks: readonly Chunk[]) {
    this.clear(index.projectId);
    this.db
      .prepare(
        "INSERT INTO bot_knowledge(project_id,generation,indexed_at,revision,files,chunks,truncated) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        index.projectId,
        generation,
        index.indexedAt,
        index.revision,
        index.files,
        index.chunks,
        Number(index.truncated),
      );
    const insert = this.db.prepare(
      "INSERT INTO bot_knowledge_chunks(project_id,path,line,revision,text_hash) VALUES(?,?,?,?,?)",
    );
    const post = this.db.prepare("INSERT INTO bot_knowledge_fts(rowid,terms) VALUES(?,?)");
    for (const chunk of chunks) {
      const id = insert.run(
        index.projectId,
        chunk.path,
        chunk.line,
        chunk.revision,
        hash(chunk.text),
      ).lastInsertRowid;
      post.run(id, tokens(chunk.text + " " + chunk.path, 160).join(" "));
    }
  }
  candidates(projectId: string, query: string, limit: number) {
    const terms = tokens(query, 24);
    if (!terms.length) return [];
    // Only generated hex tokens can reach the FTS grammar.
    return this.db
      .prepare(`SELECT c.path,c.line,c.revision,c.text_hash AS textHash FROM bot_knowledge_fts
   JOIN bot_knowledge_chunks c ON c.id=bot_knowledge_fts.rowid
   WHERE bot_knowledge_fts MATCH ? AND c.project_id=? ORDER BY rank,c.id LIMIT ?`)
      .all(terms.join(" OR "), projectId, limit) as Candidate[];
  }
}
