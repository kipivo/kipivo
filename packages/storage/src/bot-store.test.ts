import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Bot, BotTurn } from "@kipivo/protocol/domain";
import { SqliteStorage } from "./sqlite-storage.js";

const now = "2026-12-14T00:00:00.000Z";

function fixture(t: TestContext) {
  const db = new SqliteStorage({ dbPath: ":memory:" });
  t.after(() => db.close());
  function workspace(id: string): Bot {
    db.workspaces.insert({ id, name: id, createdAt: now, updatedAt: now, version: 1 });
    return {
      id: "bot-" + id,
      workspaceId: id,
      name: id,
      avatar: "",
      memory: "",
      instructions: "",
      skills: ["search"],
      environment: "local",
      modelProfile: "profile",
      createdAt: now,
      folders: [],
    };
  }
  return { db, first: workspace("first"), second: workspace("second") };
}

function message(bot: Bot, index: number): BotTurn {
  return {
    id: bot.id + "-" + index,
    workspaceId: bot.workspaceId,
    botId: bot.id,
    threadId: "thread",
    requestId: "request-" + index,
    question: "question",
    answer: "answer",
    createdAt: now,
    references: [],
    projectIds: [],
    runId: null,
  };
}

test("Bot repositories and native SQL share outer rollbacks and nested savepoints", (t) => {
  const { db, first, second } = fixture(t);
  assert.throws(
    () =>
      db.runInTransaction(() => {
        db.bots.insert({ ...first, disabled: true });
        assert.equal(db.bots.forWorkspace(first.workspaceId)?.disabled, true);
        throw new Error("rollback");
      }),
    /rollback/,
  );
  assert.equal(db.bots.ownsWorkspace(first.workspaceId), false);
  db.runInTransaction(() => {
    db.bots.insert(first);
    assert.throws(
      () =>
        db.runInTransaction(() => {
          db.bots.update({ ...first, name: "discard" });
          db.botLibrary.setDisabled(first, true);
          db.bots.append(message(first, 0));
          throw new Error("nested");
        }),
      /nested/,
    );
    db.bots.insert({ ...second, disabled: true });
  });
  assert.deepEqual(db.bots.list(), [{ ...second, disabled: true }, first]);
  assert.deepEqual(db.bots.listTurns(first.workspaceId), []);
});

test("Bot updates and ordered folder bindings stay inside their workspace and Bot", (t) => {
  const { db, first, second } = fixture(t);
  db.bots.insert(first);
  db.bots.insert(second);
  for (const [id, bot] of [
    ["z", first],
    ["a", second],
    ["b", first],
  ] as const) {
    db.projects.insert({
      id,
      workspaceId: bot.workspaceId,
      name: id,
      rootPath: "/" + id,
      kind: "git",
      createdAt: now,
      updatedAt: now,
      version: 1,
      defaultBranch: id === "z" ? "main" : undefined,
    });
    db.bots.bind(bot, id, "write");
  }
  const mismatch = { ...first, workspaceId: second.workspaceId };
  db.bots.update({ ...mismatch, name: "wrong" });
  db.bots.access(mismatch, "z", "read");
  db.bots.unbind(second, "b");
  assert.deepEqual(
    db.bots.list().map((b) => [b.name, b.folders.map((f) => [f.id, f.access])]),
    [
      ["second", [["a", "write"]]],
      [
        "first",
        [
          ["z", "write"],
          ["b", "write"],
        ],
      ],
    ],
  );
  db.bots.access(first, "b", "read");
  db.bots.unbind(first, "z");
  assert.equal(db.bots.get(second.workspaceId, first.id), undefined);
  assert.deepEqual(
    db.bots.forWorkspace(first.workspaceId)?.folders.map((f) => [f.id, f.access]),
    [["b", "read"]],
  );
});

test("Bot turn history scopes cursors, preserves JSON and keeps receipt metadata private", (t) => {
  const { db, first, second } = fixture(t);
  db.bots.insert(first);
  db.bots.insert(second);
  const digest = "a".repeat(64);
  const messages = Array.from({ length: 14 }, (_, i) => message(first, i));
  const last: BotTurn = {
    ...message(first, 14),
    projectIds: ["p"],
    smartSearch: true,
    autoRoute: true,
    attachmentDigest: digest,
    initiatedBy: "automation",
    answeredBy: "profile",
    search: "search",
    references: [
      { projectId: "p", projectName: "example", path: "file", line: 1, revision: "rev" },
    ],
  };
  messages.push(last);
  for (const m of messages) db.bots.append(m, digest);
  const other = message(second, 14);
  db.bots.append(other);
  const sibling = { ...message(first, 15), threadId: "sibling" };
  db.bots.append(sibling);
  assert.deepEqual(db.bots.findRequest(first, last.requestId), { turn: last, digest });
  assert.deepEqual(db.bots.findRequest(second, last.requestId), { turn: other, digest: null });
  assert.deepEqual(db.bots.listTurns(first.workspaceId), [...messages, sibling]);
  assert.deepEqual(db.bots.history(first, "thread"), messages.slice(-12));
  assert.deepEqual(db.bots.history(first, "thread", messages[3]!.id), messages.slice(0, 3));
  assert.deepEqual(db.bots.history(first, "thread", sibling.id), []);
  assert.deepEqual(db.bots.history(first, "thread", other.id), []);
  assert.equal(db.bots.find(second, "id", last.id), undefined);
  assert.equal(
    db.bots.find({ ...first, workspaceId: second.workspaceId }, "id", last.id),
    undefined,
  );
});
