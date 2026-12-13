import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  createDiagnosticBundle,
  createOnlineBackup,
  exportWorkspaceBundle,
  importWorkspaceBundle,
  readWorkspaceExportFile,
  verifyBackupSnapshot,
  writeDiagnosticBundleFile,
  writeWorkspaceExportFile,
} from "./backup-export.js";
import { LocalFsStorage } from "./core/fs-storage.js";
import { SqliteStorage } from "./sqlite-storage.js";

test("Phase 3: online sqlite.backup() creates verifiable snapshot and rejects incompatible schema", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-p3-backup-"));
  try {
    const dbPath = path.join(tmpDir, "core.db");
    const storage = new SqliteStorage({ dbPath });
    const now = "2026-12-11T10:00:00.000Z";
    storage.insertWorkspace({
      id: "ws_backup_01",
      name: "Primary Workspace",
      createdAt: now,
      updatedAt: now,
      version: 1,
    });

    const result = await createOnlineBackup(storage, {
      outputDir: path.join(tmpDir, "backups"),
      hostId: "host_machine_a",
      nowIso: () => now,
    });
    assert.ok(result.manifest.pagesCopied > 0);
    assert.equal(result.manifest.hostId, "host_machine_a");
    assert.ok(fs.existsSync(result.backupPath));
    assert.ok(fs.existsSync(result.manifestPath));

    const verified = verifyBackupSnapshot(result.backupPath);
    assert.equal(verified.ok, true);
    assert.equal(verified.integrityCheck, "ok");
    assert.equal(verified.compatibleWithCurrentSchema, true);

    await assert.rejects(
      createOnlineBackup(storage, {
        outputDir: path.dirname(path.dirname(result.backupPath)),
        hostId: "host_machine_a",
        nowIso: () => now,
      }),
      /EEXIST/,
    );
    const copy = new DatabaseSync(result.backupPath);
    copy.prepare("UPDATE workspaces SET name=? WHERE id=?").run("Changed", "ws_backup_01");
    copy.close();
    assert.match(verifyBackupSnapshot(result.backupPath).reason ?? "", /manifest/);
    assert.equal(storage.getWorkspace("ws_backup_01")?.name, "Primary Workspace");
    // Simulate a future incompatible schema hash — older app must reject opening/verifying it
    const futureDbPath = path.join(tmpDir, "future.db");
    fs.copyFileSync(result.backupPath, futureDbPath);
    const futureDb = new DatabaseSync(futureDbPath);
    futureDb
      .prepare("UPDATE _meta SET value = ? WHERE key = 'schema_hash'")
      .run("future_incompatible_hash_v999");
    futureDb.close();

    const rejected = verifyBackupSnapshot(futureDbPath);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.compatibleWithCurrentSchema, false);
    assert.match(rejected.reason ?? "", /Incompatible backup schema/);

    storage.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Phase 3: Machine A -> Machine B export/import rebinds paths, downgrades in-flight runs, expires pending approvals, and restores blobs/FTS", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-p3-restore-"));
  try {
    // --- Machine A ---
    const storageA = new SqliteStorage({ dbPath: path.join(tmpDir, "machine-a", "core.db") });
    const fsA = new LocalFsStorage(path.join(tmpDir, "machine-a", "fs"));
    const t0 = "2026-12-11T10:00:00.000Z";

    storageA.insertWorkspace({
      id: "ws_alpha",
      name: "Kipivo Core Workspace",
      createdAt: t0,
      updatedAt: t0,
      version: 1,
    });
    storageA.insertProject({
      id: "proj_main",
      workspaceId: "ws_alpha",
      name: "kipivo",
      kind: "git",
      rootPath: "/Users/alice/Git/kipivo",
      defaultBranch: "canary",
      createdAt: t0,
      updatedAt: t0,
      version: 1,
    });
    storageA.insertProject({
      id: "proj_notes",
      workspaceId: "ws_alpha",
      name: "notes",
      kind: "directory",
      rootPath: "/Users/alice/Notes",
      createdAt: t0,
      updatedAt: t0,
      version: 1,
    });
    storageA.insertTask({
      id: "tsk_01",
      workspaceId: "ws_alpha",
      projectId: "proj_main",
      prompt: "Implement Noise E2EE framing and verify cross-machine backup",
      createdAt: t0,
      updatedAt: t0,
      version: 1,
    });

    // Completed run + In-flight running run (must downgrade to interrupted on Machine B)
    storageA.insertRun({
      id: "run_done",
      summary: "Completed test task",
      workspaceId: "ws_alpha",
      taskId: "tsk_01",
      projectId: "proj_main",
      executionId: "exec_done",
      status: "succeeded",
      executorMode: "api",
      parentRunId: null,
      forkFromCheckpointId: null,
      baseSha: "abc1234",
      worktreePath: "/Users/alice/.kipivo/wt/run_done",
      createdAt: t0,
      updatedAt: t0,
      version: 2,
    });
    storageA.insertRun({
      id: "run_live",
      workspaceId: "ws_alpha",
      taskId: "tsk_01",
      projectId: "proj_main",
      executionId: "exec_live",
      status: "running",
      executorMode: "api",
      parentRunId: "run_done",
      forkFromCheckpointId: "chk_01",
      baseSha: "abc1234",
      worktreePath: "/Users/alice/.kipivo/wt/run_live",
      createdAt: t0,
      updatedAt: t0,
      version: 1,
    });

    // Pending approval on Machine A (must expire on Machine B)
    storageA.insertApproval({
      id: "apr_pending",
      workspaceId: "ws_alpha",
      runId: "run_live",
      executionId: "exec_live",
      actionKind: "shell.exec",
      summary: "Run pnpm test",
      digest: "a".repeat(64),
      status: "pending",
      expiresAt: "2026-12-11T10:15:00.000Z",
      createdAt: t0,
      version: 1,
    });

    storageA.insertCheckpoint({
      id: "chk_01",
      workspaceId: "ws_alpha",
      runId: "run_done",
      commitSha: "def5678",
      label: "Before merge",
      createdAt: t0,
    });

    const blobBytes = Buffer.from("diff --git a/a.ts b/a.ts\n+console.log('ok');\n", "utf8");
    const storedBlob = fsA.storeArtifactBytes(blobBytes);
    storageA.insertArtifact({
      id: "art_diff",
      workspaceId: "ws_alpha",
      runId: "run_done",
      mimeType: "text/x-diff",
      byteSize: storedBlob.byteSize,
      sha256: storedBlob.sha256,
      createdAt: t0,
    });

    fsA.appendTranscriptLine("ws_alpha", "run_done", {
      seq: 1,
      role: "assistant",
      text: "Checks passed",
    });

    // Local host receipts, outbox, and PTY sessions MUST NOT cross over to Machine B
    storageA.insertCommandReceipt({
      commandId: "cmd_secret_01",
      workspaceId: "ws_alpha",
      deviceId: "dev_machine_a_phone",
      nonce: "nonce_01",
      commandType: "task.create",
      resultJson: JSON.stringify({ ok: true }),
      createdAt: t0,
    });
    storageA.enqueueOutbox("dedupe_01", "runner.dispatch", { runId: "run_live" }, t0);
    storageA.insertPtySession({
      id: "pty_local_a",
      workspaceId: "ws_alpha",
      runId: "run_live",
      owner: "agent",
      cols: 120,
      rows: 40,
      cwd: "/Users/alice/Git/kipivo",
      active: true,
      createdAt: t0,
    });

    storageA.appendWorkspaceEvent({
      eventId: "evt_01",
      workspaceId: "ws_alpha",
      at: t0,
      entityType: "task",
      entityId: "tsk_01",
      kind: "task.created",
      version: 1,
      payload: { taskId: "tsk_01" },
    });

    storageA.bots.insert({
      id: "bot_demo",
      workspaceId: "ws_alpha",
      avatar: "",
      skills: [],
      environment: "local",
      folders: [],
      name: "Demo",
      instructions: "",
      memory: "Concise",
      modelProfile: "demo",
      createdAt: t0,
    });
    storageA.bots.bind(storageA.bots.list("ws_alpha")[0]!, "proj_main", "write");
    storageA.bots.append({
      id: "turn_demo",
      workspaceId: "ws_alpha",
      botId: "bot_demo",
      threadId: "thread_demo",
      requestId: "b9ec855a-c8d2-4e05-82df-5695459bdc46",
      question: "Progress?",
      answer: "Done",
      projectIds: ["proj_main"],
      references: [
        { projectId: "proj_main", projectName: "Test", path: "test.ts", line: 1, revision: "rev" },
      ],
      createdAt: t0,
      runId: "run_done",
    });
    storageA.botPlans.insert({
      id: "plan",
      workspaceId: "ws_alpha",
      botId: "bot_demo",
      threadId: "thread_demo",
      projectId: "proj_main",
      name: "Check",
      goalId: null,
      nextAt: t0,
      schedule: { kind: "daily", timeZone: "UTC", time: "09:00" },
      notify: true,
      quietHours: null,
      paused: null,
      version: 1,
    });
    const snapshot = await createOnlineBackup(storageA, {
      hostId: "host_machine_a",
      outputDir: path.join(tmpDir, "backups"),
    });
    const restoredSnapshot = new SqliteStorage({ dbPath: snapshot.backupPath });
    assert.equal(restoredSnapshot.botPlans.get("plan")?.paused, "restored");
    restoredSnapshot.close();
    assert.equal(storageA.botPlans.get("plan")?.paused, null);
    const bundle = exportWorkspaceBundle(storageA, fsA, {
      workspaceId: "ws_alpha",
      sourceHostId: "host_machine_a",
      nowIso: () => "2026-12-11T10:05:00.000Z",
    });
    const exportPath = path.join(tmpDir, "export", "ws_alpha.kipivo-export.json");
    const written = writeWorkspaceExportFile(bundle, exportPath);
    assert.equal(written.counts.runs, 2);
    assert.equal(written.counts.artifactBlobs, 1);

    // --- Machine B ---
    const storageB = new SqliteStorage({ dbPath: path.join(tmpDir, "machine-b", "core.db") });
    const fsB = new LocalFsStorage(path.join(tmpDir, "machine-b", "fs"));

    const loadedBundle = readWorkspaceExportFile(exportPath);
    const restored = importWorkspaceBundle(storageB, fsB, loadedBundle, {
      targetHostId: "host_machine_b",
      projectPathMap: {
        "/Users/alice/Git/kipivo": "/Users/bob/Code/kipivo",
      },
      nowIso: () => "2026-12-11T10:10:00.000Z",
    });

    assert.equal(restored.workspaceId, "ws_alpha");
    assert.equal(storageB.bots.list("ws_alpha")[0]?.memory, "Concise");
    assert.equal(storageB.bots.listTurns("ws_alpha")[0]?.runId, "run_done");
    importWorkspaceBundle(storageB, fsB, loadedBundle, {
      targetHostId: "host_machine_b",
      targetWorkspaceId: "ws_copy",
    });
    const copy = storageB.bots.list("ws_copy")[0]!;
    const copiedTurn = storageB.bots.listTurns("ws_copy")[0]!;
    assert.notEqual(copy.id, "bot_demo");
    assert.equal(copiedTurn.botId, copy.id);
    assert.equal(storageB.bots.list("ws_alpha")[0]?.folders[0]?.access, "read");
    assert.equal(storageB.botPlans.get("plan")?.paused, "restored");
    assert.deepEqual(copy.folders, []);
    const copiedPlan = storageB.botPlans.listWorkspace("ws_copy")[0]!;
    assert.equal(copiedPlan.paused, "restored");
    assert.equal(copiedPlan.threadId, copiedTurn.threadId);
    assert.equal(copiedPlan.botId, copy.id);
    assert.equal(copiedPlan.projectId, copiedTurn.references[0]?.projectId);
    assert.equal(storageB.getRun(copiedTurn.runId!)?.projectId, copiedTurn.projectIds?.[0]);
    assert.notEqual(copiedTurn.threadId, "thread_demo");
    assert.deepEqual(restored.remappedProjectIds, ["proj_main"]);
    assert.deepEqual(restored.unmappedProjectIds, ["proj_notes"]);
    assert.deepEqual(restored.downgradedRunIds, ["run_live"]);
    assert.deepEqual(restored.expiredApprovalIds, ["apr_pending"]);

    // Verify remapped project path
    assert.equal(storageB.getProject("proj_main")?.rootPath, "/Users/bob/Code/kipivo");
    assert.equal(storageB.getProject("proj_notes")?.rootPath, "/Users/alice/Notes");

    // Verify run statuses and cleared stale worktreePath
    assert.equal(storageB.getRun("run_done")?.status, "succeeded");
    assert.equal(storageB.getRun("run_done")?.summary, "Completed test task");
    assert.equal(storageB.getRun("run_done")?.worktreePath, undefined);
    assert.equal(storageB.getRun("run_live")?.status, "interrupted");
    assert.equal(storageB.getRun("run_live")?.worktreePath, undefined);

    // Verify pending approval expired
    assert.equal(storageB.getApproval("apr_pending")?.status, "expired");

    // Verify artifact bytes & transcript restored
    const restoredBytes = fsB.readArtifactBytes(storedBlob.sha256);
    assert.deepEqual(restoredBytes, blobBytes);
    assert.equal(fsB.readTranscriptLines("ws_alpha", "run_done").length, 1);

    // Verify FTS5 search rebuilt on Machine B
    const hits = storageB.searchWorkspace("ws_alpha", "Noise E2EE");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.entityId, "tsk_01");

    // Verify Machine A receipts / outbox / PTY were NOT copied
    assert.equal(storageB.getCommandReceipt("cmd_secret_01"), null);
    assert.equal(storageB.listPendingOutbox().length, 0);
    assert.equal(storageB.getPtySession("pty_local_a"), null);

    // Verify workspace.restored audit event was appended at seq=2
    const eventsB = storageB.listAllWorkspaceEvents("ws_alpha");
    assert.equal(eventsB.length, 2);
    assert.equal(eventsB[1]?.kind, "workspace.restored");
    assert.equal(eventsB[1]?.workspaceSeq, 2);

    // Verify tampered artifact blob fails SHA-256 check before writing to DB
    const tamperedBundle = readWorkspaceExportFile(exportPath);
    tamperedBundle.artifactBlobs[0]!.dataBase64 = Buffer.from("tampered").toString("base64");
    assert.throws(
      () =>
        importWorkspaceBundle(storageB, fsB, tamperedBundle, {
          targetHostId: "host_machine_b",
          targetWorkspaceId: "ws_tampered",
        }),
      /Artifact digest mismatch/,
    );
    assert.equal(storageB.getWorkspace("ws_tampered"), null);

    storageA.close();
    storageB.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Phase 3: diagnostic bundle strips prompts/content and redacts secrets", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-p3-diag-"));
  try {
    const storage = new SqliteStorage({ dbPath: path.join(tmpDir, "core.db") });
    const now = "2026-12-11T10:00:00.000Z";
    storage.insertWorkspace({
      id: "ws_diag",
      name: "Diag WS token=supersecret123",
      createdAt: now,
      updatedAt: now,
      version: 1,
    });
    storage.appendWorkspaceEvent({
      eventId: "evt_diag_01",
      workspaceId: "ws_diag",
      at: now,
      entityType: "run",
      entityId: "run_01",
      kind: "run.failed",
      version: 1,
      payload: {
        prompt: "My proprietary source code prompt that must never leak",
        diff: "+++ b/secret.ts\n+const key = '123'",
        errorMessage:
          "Auth failed with sk-ant-api03-1234567890abcdef and Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig and ghp_1234567890abcdef123456",
        code: "UPSTREAM_AUTH_ERROR",
      },
    });

    const diag = createDiagnosticBundle(storage, {
      hostId: "host_diag",
      nowIso: () => now,
    });
    assert.ok(diag.redactionCount >= 5);

    const outPath = path.join(tmpDir, "diagnostics.json");
    writeDiagnosticBundleFile(diag, outPath);
    const rawText = fs.readFileSync(outPath, "utf8");

    assert.equal(rawText.includes("proprietary source code"), false);
    assert.equal(rawText.includes("secret.ts"), false);
    assert.equal(rawText.includes("sk-ant-api03"), false);
    assert.equal(rawText.includes("eyJhbGciOiJIUzI1NiJ9"), false);
    assert.equal(rawText.includes("ghp_1234567890"), false);
    assert.equal(rawText.includes("supersecret123"), false);
    assert.equal(rawText.includes("UPSTREAM_AUTH_ERROR"), true);

    storage.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
