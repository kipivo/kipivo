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
      storage.workspaces.insert({
        id: "ws_1",
        name: "Main Workspace",
        createdAt: "2026-12-11T08:00:00.000Z",
        updatedAt: "2026-12-11T08:00:00.000Z",
        version: 1,
      });
      storage.projects.insert({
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
      storage.tasks.insert({
        id: "task_1",
        workspaceId: "ws_1",
        projectId: "proj_1",
        prompt: "Implement persistent PTY snapshot streaming",
        createdAt: "2026-12-11T08:00:00.000Z",
        updatedAt: "2026-12-11T08:00:00.000Z",
        version: 1,
      });
      const ev1 = storage.events.append({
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
      storage.outbox.enqueue({
        dedupeKey: "exec:1",
        kind: "runner.send",
        payload: { type: "execution.cancel", executionId: "exec_1" },
        nowIso: "2026-12-11T08:00:00.000Z",
      });
    });

    const hits = storage.search.query({ workspaceId: "ws_1", query: "PTY snapshot" });
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.entityId, "task_1");

    assert.throws(() => {
      storage.runInTransaction(() => {
        storage.events.append({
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

    const events = storage.events.listAfter({ workspaceId: "ws_1", afterSeq: 0 });
    assert.equal(events.length, 1);
    assert.equal(events[0]?.eventId, "ev_1");

    const copiedPages = await storage.backupTo(backupPath);
    assert.ok(copiedPages > 0);
    assert.equal(fs.existsSync(backupPath), true);

    const restored = new SqliteStorage({ dbPath: backupPath });
    try {
      assert.equal(
        restored.tasks.get("task_1")?.prompt,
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
  db.workspaces.insert({ id: "ws", name: "workspace", createdAt: at, updatedAt: at, version: 1 });
  db.projects.insert({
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
        db.tasks.insert({ ...task, id: "task" });
        db.runInTransaction(() => {
          db.goals.insert(goal);
          db.outbox.enqueue({
            dedupeKey: "send",
            kind: "runner.send",
            payload: { type: "execution.cancel", executionId: "exec_1" },
            nowIso: at,
          });
        });
        assert.ok(db.goals.get("goal"));
        assert.equal(db.search.query({ workspaceId: "ws", query: "rollbacktoken" }).length, 1);
        throw Error("roll back outer");
      }),
    /roll back outer/,
  );
  assert.equal(db.tasks.get("task"), null);
  assert.equal(db.goals.get("goal"), null);
  assert.deepEqual(db.outbox.listPending(), []);
  assert.deepEqual(db.search.query({ workspaceId: "ws", query: "rollbacktoken" }), []);
  db.runInTransaction(() => {
    db.tasks.insert({ ...task, id: "kept" });
    assert.throws(
      () =>
        db.runInTransaction(() => {
          db.goals.insert(goal);
          throw Error("roll back savepoint");
        }),
      /roll back savepoint/,
    );
  });
  assert.ok(db.tasks.get("kept"));
  assert.equal(db.goals.get("goal"), null);
});

test("repository inputs preserve named run fields and reject stale or repeated decisions", (t) => {
  const db = new SqliteStorage({ dbPath: ":memory:" });
  t.after(() => db.close());
  const at = "2026-12-13T00:00:00.000Z";
  const later = "2026-12-13T01:00:00.000Z";
  const initial = { createdAt: at, updatedAt: at, version: 1 };
  db.workspaces.insert({ id: "ws", name: "Workspace", ...initial });
  db.projects.insert({
    id: "pr",
    workspaceId: "ws",
    name: "Project",
    rootPath: "/tmp/app",
    kind: "git",
    ...initial,
  });
  db.tasks.insert({ id: "task", workspaceId: "ws", projectId: "pr", prompt: "Test", ...initial });
  db.runs.insert({
    ...initial,
    id: "run",
    taskId: "task",
    workspaceId: "ws",
    projectId: "pr",
    executionId: "exec",
    executorMode: "api",
    status: "running",
    parentRunId: null,
    forkFromCheckpointId: null,
    retryBlocked: true,
  });
  const patch = {
    status: "awaiting_approval",
    updatedAt: later,
    retryBlocked: false,
    baseSha: "base",
    headSha: "head",
    worktreePath: "/tmp/worktree",
    harnessState: "running",
    resolvedProfileName: "profile",
    resolvedProvider: "provider",
    resolvedModelId: "model",
    lastCheck: { checkId: "check", status: "passed", digest: "a".repeat(64) },
    summary: "Pending",
  } as const;
  const result = db.runs.updateState({ id: "run", expectedVersion: 1, patch });
  assert.ok(result);
  assert.deepEqual(result, { ...result, ...patch, version: 2 });
  assert.equal(
    db.runs.updateState({
      id: "run",
      expectedVersion: 1,
      patch: { status: "failed", updatedAt: at },
    }),
    null,
  );
  assert.deepEqual(db.runs.getByExecutionId("exec"), result);
  db.approvals.insert({
    id: "approval",
    workspaceId: "ws",
    runId: "run",
    executionId: "exec",
    actionKind: "test",
    summary: "Confirm",
    digest: "b".repeat(64),
    status: "pending",
    createdAt: at,
    expiresAt: later,
    version: 1,
  });
  const input = { id: "approval", status: "denied", resolvedAt: later } as const;
  assert.equal(db.approvals.resolve({ ...input, expectedVersion: 0 }), null);
  const resolved = db.approvals.resolve({ ...input, expectedVersion: 1 });
  assert.equal(resolved?.resolvedAt, later);
  assert.equal(resolved?.status, "denied");
  assert.equal(db.approvals.resolve({ ...input, status: "allowed", expectedVersion: 2 }), null);
  assert.deepEqual(db.approvals.get(input.id), resolved);
});

test("outbox receipt reconciliation stays transactional and never acknowledges pending rows", (t) => {
  const db = new SqliteStorage({ dbPath: ":memory:" });
  t.after(() => db.close());
  const at = "2026-12-13T00:00:00.000Z";
  for (const dedupeKey of ["first", "second", "first"]) {
    db.outbox.enqueue({
      dedupeKey,
      kind: "runner.send",
      payload: { type: "execution.cancel", executionId: dedupeKey },
      nowIso: at,
    });
  }
  const pending = db.outbox.listPending();
  assert.equal(pending.length, 2);
  assert.equal(JSON.parse(pending[0]!.payloadJson).executionId, "first");
  db.outbox.markStatus({ id: pending[0]!.id, status: "dispatched", nowIso: at });
  const receipts = { keys: ["first", "second"], at };
  assert.throws(
    () =>
      db.runInTransaction(() => {
        db.outbox.confirmReceipts(receipts);
        assert.equal(db.diagnostics.stats().outboxByStatus.acked, 1);
        throw Error("rollback receipt");
      }),
    /rollback receipt/,
  );
  assert.equal(db.diagnostics.stats().outboxByStatus.dispatched, 1);
  db.outbox.confirmReceipts(receipts);
  assert.deepEqual(db.diagnostics.stats().outboxByStatus, {
    pending: 1,
    dispatched: 0,
    acked: 1,
    failed: 0,
  });
  assert.equal(db.outbox.listPending()[0]?.dedupeKey, "second");
});
