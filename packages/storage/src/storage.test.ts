import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LocalFsStorage, SqliteStorage, type GoalRecord } from "./index.js";

test("SqliteStorage persists CQRS-Lite transactions, FTS5 search, and online backup", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-storage-test-"));
  const dbPath = path.join(dir, "core.db");
  const backupPath = path.join(dir, "backups/core-backup.db");
  const storage = new SqliteStorage({ dbPath });

  try {
    storage.runInTransaction(() => {
      storage.insertWorkspace({
        id: "ws_1",
        name: "Main Workspace",
        createdAt: "2026-12-11T08:00:00.000Z",
        updatedAt: "2026-12-11T08:00:00.000Z",
        version: 1,
      });
      storage.insertProject({
        id: "proj_1",
        workspaceId: "ws_1",
        name: "kipivo",
        kind: "git",
        rootPath: "/tmp/kipivo",
        defaultBranch: "canary",
        createdAt: "2026-12-11T08:00:00.000Z",
        updatedAt: "2026-12-11T08:00:00.000Z",
        version: 1,
      });
      storage.insertTask({
        id: "task_1",
        workspaceId: "ws_1",
        projectId: "proj_1",
        prompt: "Implement persistent PTY snapshot streaming",
        createdAt: "2026-12-11T08:00:00.000Z",
        updatedAt: "2026-12-11T08:00:00.000Z",
        version: 1,
      });
      const ev1 = storage.appendWorkspaceEvent({
        eventId: "ev_1",
        workspaceId: "ws_1",
        at: "2026-12-11T08:00:00.000Z",
        entityType: "task",
        entityId: "task_1",
        kind: "task.created",
        version: 1,
        payload: { taskId: "task_1" },
      });
      assert.equal(ev1.workspaceSeq, 1);
      storage.enqueueOutbox(
        "exec:1",
        "runner.dispatch",
        { runId: "run_1" },
        "2026-12-11T08:00:00.000Z",
      );
    });

    const hits = storage.searchWorkspace("ws_1", "PTY snapshot");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.entityId, "task_1");

    assert.throws(() => {
      storage.runInTransaction(() => {
        storage.appendWorkspaceEvent({
          eventId: "ev_rollback",
          workspaceId: "ws_1",
          at: "2026-12-11T08:00:01.000Z",
          entityType: "task",
          entityId: "task_1",
          kind: "task.updated",
          version: 2,
          payload: {},
        });
        throw new Error("simulated crash before commit");
      });
    });

    const events = storage.listWorkspaceEventsAfter("ws_1", 0);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.eventId, "ev_1");

    const copiedPages = await storage.backupTo(backupPath);
    assert.ok(copiedPages > 0);
    assert.equal(fs.existsSync(backupPath), true);

    const restored = new SqliteStorage({ dbPath: backupPath });
    try {
      assert.equal(
        restored.getTask("task_1")?.prompt,
        "Implement persistent PTY snapshot streaming",
      );
    } finally {
      restored.close();
    }
  } finally {
    storage.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("LocalFsStorage handles JSONL transcripts, content-addressed artifacts, and staging GC", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-fs-test-"));
  const fsStore = new LocalFsStorage(dir);

  try {
    fsStore.appendTranscriptLine("ws_1", "run_1", { seq: 1, role: "user", text: "hello" });
    fsStore.appendTranscriptLine("ws_1", "run_1", { seq: 2, role: "assistant", text: "world" });
    const lines = fsStore.readTranscriptLines("ws_1", "run_1");
    assert.equal(lines.length, 2);
    assert.equal(lines[1]?.text, "world");

    const payload = Buffer.from("diff --git a/a.ts b/a.ts\n");
    const blob = fsStore.storeArtifactBytes(payload);
    assert.equal(blob.byteSize, payload.byteLength);
    assert.deepEqual(fsStore.readArtifactBytes(blob.sha256), payload);

    assert.throws(() => fsStore.storeArtifactBytes(payload, "0".repeat(64)));

    fs.writeFileSync(path.join(dir, "staging", "orphan.tmp"), "partial");
    assert.equal(fsStore.gcOrphanedStaging(), 1);
    assert.equal(fsStore.gcOrphanedStaging(), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("nested saves and rollback share one transaction across repositories and the FTS index", (t) => {
  const db = new SqliteStorage({ dbPath: ":memory:" });
  t.after(() => db.close());
  const at = "2026-12-11T08:00:00.000Z";
  db.insertWorkspace({ id: "ws", name: "workspace", createdAt: at, updatedAt: at, version: 1 });
  db.insertProject({
    id: "project",
    workspaceId: "ws",
    name: "Example",
    kind: "directory",
    rootPath: "/tmp/project",
    createdAt: at,
    updatedAt: at,
    version: 1,
  });
  const task = {
    workspaceId: "ws",
    projectId: "project",
    prompt: "rollbacktoken",
    createdAt: at,
    updatedAt: at,
    version: 1,
  };
  const goal: GoalRecord = {
    goalId: "goal",
    workspaceId: "ws",
    title: "test",
    kind: "outcome",
    state: "active",
    domain: null,
    description: null,
    rules: [],
    doneWhen: [],
    createdAt: at,
    updatedAt: at,
    revision: 1,
  };
  assert.throws(
    () =>
      db.runInTransaction(() => {
        db.insertTask({ ...task, id: "task" });
        db.runInTransaction(() => {
          db.insertGoal(goal);
          db.enqueueOutbox("send", "runner.dispatch", {}, at);
        });
        assert.ok(db.getGoal("goal"));
        assert.equal(db.searchWorkspace("ws", "rollbacktoken").length, 1);
        throw Error("roll back outer");
      }),
    /roll back outer/,
  );
  assert.equal(db.getTask("task"), null);
  assert.equal(db.getGoal("goal"), null);
  assert.deepEqual(db.listPendingOutbox(), []);
  assert.deepEqual(db.searchWorkspace("ws", "rollbacktoken"), []);
  db.runInTransaction(() => {
    db.insertTask({ ...task, id: "kept" });
    assert.throws(
      () =>
        db.runInTransaction(() => {
          db.insertGoal(goal);
          throw Error("roll back savepoint");
        }),
      /roll back savepoint/,
    );
  });
  assert.ok(db.getTask("kept"));
  assert.equal(db.getGoal("goal"), null);
});
