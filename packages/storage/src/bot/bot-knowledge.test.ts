import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { BOT_KNOWLEDGE_SQL, BotKnowledgeStore } from "./bot-knowledge.js";

test("knowledge stores only hashed terms and removes the postings on rebuild or unbind", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE bot_folders(project_id TEXT PRIMARY KEY,workspace_id TEXT,bot_id TEXT);
   CREATE TABLE bots(id TEXT PRIMARY KEY,workspace_id TEXT);
   CREATE TABLE tasks(id TEXT PRIMARY KEY);
   CREATE TABLE bot_jobs(id TEXT PRIMARY KEY,body TEXT,status TEXT);
   CREATE TABLE bot_disabled(bot_id TEXT);
   INSERT INTO bot_folders VALUES ('a','w','one'),('b','v','two');
   ${BOT_KNOWLEDGE_SQL}
   CREATE VIRTUAL TABLE vocab USING fts5vocab(bot_knowledge_fts,'row');`);
  const store = new BotKnowledgeStore(db);
  const build = (projectId: string, value: string) =>
    store.replace(
      {
        projectId,
        indexedAt: "2026-12-12T00:00:00Z",
        revision: "rev",
        files: 1,
        chunks: 1,
        truncated: false,
        nextCheckAt: null,
        checkedAt: "2026-12-12T00:00:00Z",
        pausedReason: null,
      },
      {
        generation: "generation",
        identity: "identity",
        chunks: [{ path: "demo.ts", line: 1, revision: "rev", text: value }],
      },
    );
  build("a", "function validateSession() {} // 登录校验");
  build("b", "function refreshSession() {}");
  assert.equal(store.candidates("a", { query: "Session", limit: 2 }).length, 1);
  assert.equal(store.candidates("b", { query: "validate", limit: 2 }).length, 0);
  assert.equal(store.candidates("a", { query: "validateSession", limit: 2 }).length, 1);
  assert.equal(store.candidates("b", { query: "validateSession", limit: 2 }).length, 0);
  assert.equal(store.candidates("a", { query: "demoWatchTest", limit: 2 }).length, 0);
  assert.deepEqual(
    store.list({ workspaceId: "w", id: "one" }).map((i) => i.projectId),
    ["a"],
  );
  assert.equal(store.candidates("a", { query: "登录", limit: 2 }).length, 1);
  assert.equal(store.candidates("a", { query: '") OR * (', limit: 2 }).length, 0);
  assert.ok(
    db
      .prepare("SELECT terms FROM bot_knowledge_fts")
      .all()
      .every((r) => r.terms === null),
  );
  const vocabulary = db.prepare("SELECT term FROM vocab").all();
  assert.ok(vocabulary.length > 0);
  assert.ok(vocabulary.every((row) => /^[a-f0-9]{24}$/.test(String(row.term))));
  // An unrelated commit must not rebuild the FTS postings of a stable passage.
  db.exec(`CREATE TEMP TRIGGER protect_stable BEFORE DELETE ON bot_knowledge_chunks
    WHEN old.project_id='b' BEGIN SELECT RAISE(ABORT,'stable posting removed'); END;`);
  store.replace(
    { ...store.list({ workspaceId: "v", id: "two" })[0]!, revision: "updated" },
    {
      generation: "new-generation",
      identity: "identity",
      chunks: [
        { path: "demo.ts", line: 1, text: "function refreshSession() {}", revision: "updated" },
      ],
    },
  );
  assert.equal(store.candidates("b", { query: "refresh", limit: 1 })[0]?.revision, "updated");
  db.exec("DROP TRIGGER protect_stable");
  db.exec("BEGIN");
  build("a", "unrelated");
  db.exec("ROLLBACK");
  assert.equal(store.candidates("a", { query: "登录", limit: 2 }).length, 1);
  build("a", "unrelated");
  assert.equal(store.candidates("a", { query: "登录", limit: 2 }).length, 0);
  assert.equal(store.candidates("b", { query: "session", limit: 2 }).length, 1);
  db.exec("DELETE FROM bot_folders");
  assert.equal(db.prepare("SELECT count(*) AS count FROM vocab").get()?.count, 0);
  assert.equal(store.generation("a"), undefined);
});
