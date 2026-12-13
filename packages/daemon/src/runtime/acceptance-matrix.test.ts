import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  classifyAutonomyTier,
  computeApprovalDigest,
  PolicyEngine,
  type RunnerPort,
} from "@kipivo/core";
import {
  generateStaticKeyPair,
  LinkChannel,
  MuxFlags,
  NoiseIKInitiator,
  NoiseIKResponder,
  PeerAuthorizationRegistry,
  PriorityMuxScheduler,
} from "@kipivo/link";
import type { CoreToRunnerMessage, RunnerToCoreMessage } from "@kipivo/protocol/runner";
import {
  createDiagnosticBundle,
  createOnlineBackup,
  exportWorkspaceBundle,
  importWorkspaceBundle,
  verifyBackupSnapshot,
} from "@kipivo/storage";
import { createHash } from "node:crypto";
import { startDaemon } from "./server.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

function runnerBinaryPath(): string {
  const ext = process.platform === "win32" ? ".exe" : "";
  return path.join(REPO_ROOT, "target", "debug", `kipivod${ext}`);
}

class ControllableRunner implements RunnerPort {
  sent: CoreToRunnerMessage[] = [];
  readonly #handlers = new Set<(msg: RunnerToCoreMessage) => void>();
  reconcileMode: "running" | "unknown" = "running";

  async send(message: CoreToRunnerMessage): Promise<void> {
    this.sent.push(message);
    if (message.type === "execution.reconcile") {
      const entries = message.executionIds.map((executionId) => ({
        executionId,
        state: this.reconcileMode,
        lastSpoolSeq: this.reconcileMode === "running" ? 5 : 0,
      }));
      this.emit({ type: "execution.reconcile.result", entries });
    }
  }

  onMessage(handler: (message: RunnerToCoreMessage) => void): () => void {
    this.#handlers.add(handler);
    return () => this.#handlers.delete(handler);
  }

  emit(msg: RunnerToCoreMessage): void {
    for (const h of this.#handlers) h(msg);
  }
}

test("GA Gate 1 (Crash & Idempotency): duplicate commandId replays across daemon restart and duplicate device nonce is rejected", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-ga-gate1-"));
  const runner1 = new ControllableRunner();
  let daemon = await startDaemon({ stateDir, runner: runner1, hostId: "host_gate1" });

  try {
    const ws = daemon.engine.createWorkspace("Idempotency WS");
    const proj = daemon.engine.registerProject({
      workspaceId: ws.id,
      name: "repo",
      kind: "directory",
      rootPath: stateDir,
    });

    const now = Date.now();
    const env = {
      v: 1 as const,
      commandId: "cmd_idempotent_1",
      clientKind: "local" as const,
      deviceId: "dev_cli_1",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce_unique_001",
      body: { type: "task.create" as const, projectId: proj.id, prompt: "Run once only" },
    };

    const first = daemon.engine.executeCommand(env);
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.replayed, false);

    // Simulate crash & restart of Core daemon on the same core.db
    await daemon.stop("simulated crash");
    const runner2 = new ControllableRunner();
    daemon = await startDaemon({
      stateDir,
      runner: runner2,
      hostId: "host_gate1",
      resetOnSchemaMismatch: false,
    });

    // Replaying exact commandId after restart returns cached receipt with zero duplicate tasks
    const replayed = daemon.engine.executeCommand(env);
    assert.equal(replayed.ok, true);
    if (!replayed.ok) return;
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.workspaceSeq, first.workspaceSeq);
    assert.equal(daemon.storage.tasks.list(ws.id).length, 1);

    // Reusing same (deviceId, nonce) with a brand new commandId must be rejected
    const replayAttack = daemon.engine.executeCommand({
      ...env,
      commandId: "cmd_idempotent_2",
    });
    assert.equal(replayAttack.ok, false);
    if (!replayAttack.ok) {
      assert.equal(replayAttack.code, "REPLAY_DETECTED");
    }
  } finally {
    await daemon.stop("cleanup");
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("GA Gate 2 (Three-State Exit & Reconciliation): hot restart recovers running execution, power-loss marks unknown, explicit stop cleans up socket", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-ga-gate2-"));
  const runner1 = new ControllableRunner();
  let daemon = await startDaemon({ stateDir, runner: runner1, hostId: "host_gate2" });

  try {
    const ws = daemon.engine.createWorkspace("Reconcile WS");
    const proj = daemon.engine.registerProject({
      workspaceId: ws.id,
      name: "repo",
      kind: "directory",
      rootPath: stateDir,
    });
    const now = Date.now();
    const taskRes = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_g2_task",
      clientKind: "local",
      deviceId: "dev_1",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce_g2_task",
      body: { type: "task.create", projectId: proj.id, prompt: "Long running task" },
    });
    assert.equal(taskRes.ok, true);
    if (!taskRes.ok) return;

    const runRes = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_g2_run",
      clientKind: "local",
      deviceId: "dev_1",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce_g2_run",
      body: { type: "run.start", mode: "worktree_only", taskId: String(taskRes.data.taskId) },
    });
    assert.equal(runRes.ok, true);
    if (!runRes.ok) return;
    const runId = String(runRes.data.runId);
    const executionId = String(runRes.data.executionId);
    await daemon.engine.flushOutbox();

    // Mark accepted so run is actively running
    runner1.emit({
      type: "execution.accepted",
      executionId,
      worktreePath: stateDir,
      acceptedAt: new Date().toISOString(),
    });
    assert.equal(daemon.storage.runs.get(runId)?.status, "running");

    // 1. Core hot restart while Runner still holds execution -> reconciles back to running
    const socketPath1 = daemon.info.socketPath;
    await daemon.stop("hot restart");
    assert.equal(fs.existsSync(socketPath1), false);

    const runnerHot = new ControllableRunner();
    runnerHot.reconcileMode = "running";
    daemon = await startDaemon({
      stateDir,
      runner: runnerHot,
      hostId: "host_gate2",
      resetOnSchemaMismatch: false,
    });
    assert.equal(daemon.storage.runs.get(runId)?.status, "running");

    // 2. Power-loss restart where Runner reports execution as unknown -> run transitions to unknown
    await daemon.stop("power loss");
    const runnerLost = new ControllableRunner();
    runnerLost.reconcileMode = "unknown";
    daemon = await startDaemon({
      stateDir,
      runner: runnerLost,
      hostId: "host_gate2",
      resetOnSchemaMismatch: false,
    });
    assert.equal(daemon.storage.runs.get(runId)?.status, "unknown");
  } finally {
    const finalSocket = daemon.info.socketPath;
    await daemon.stop("explicit shutdown");
    assert.equal(fs.existsSync(finalSocket), false);
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("GA Gate 3 (Multi-Client Concurrency): approval race yields single winner + ALREADY_DECIDED / STALE_VERSION / DIGEST_MISMATCH", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-ga-gate3-"));
  const daemon = await startDaemon({ stateDir, hostId: "host_gate3" });

  try {
    const ws = daemon.engine.createWorkspace("Race WS");
    const proj = daemon.engine.registerProject({
      workspaceId: ws.id,
      name: "repo",
      kind: "directory",
      rootPath: stateDir,
    });
    const now = Date.now();
    const taskRes = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_g3_task",
      clientKind: "local",
      deviceId: "dev_desktop",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce_g3_task",
      body: { type: "task.create", projectId: proj.id, prompt: "Race approval" },
    });
    assert.equal(taskRes.ok, true);
    if (!taskRes.ok) return;
    const runRes = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_g3_run",
      clientKind: "local",
      deviceId: "dev_desktop",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce_g3_run",
      body: { type: "run.start", mode: "worktree_only", taskId: String(taskRes.data.taskId) },
    });
    assert.equal(runRes.ok, true);
    if (!runRes.ok) return;
    const runId = String(runRes.data.runId);
    const executionId = String(runRes.data.executionId);

    const hashPort = {
      sha256Hex: (input: string) => createHash("sha256").update(input).digest("hex"),
    };
    const digest = computeApprovalDigest(hashPort, "bash", { cmd: "git status" });
    daemon.storage.approvals.insert({
      id: "apr_race_1",
      workspaceId: ws.id,
      runId,
      executionId,
      actionKind: "bash",
      summary: "Run git status",
      digest,
      status: "pending",
      expiresAt: new Date(now + 60_000).toISOString(),
      createdAt: new Date(now).toISOString(),
      version: 1,
    });

    // Tampered digest fails with DIGEST_MISMATCH
    const badDigest = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_g3_bad_digest",
      clientKind: "remote",
      deviceId: "dev_mobile",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce_g3_bad_digest",
      expectedVersion: 1,
      body: {
        type: "approval.respond",
        approvalId: "apr_race_1",
        decision: "allow",
        digest: "f".repeat(64),
      },
    });
    assert.equal(badDigest.ok, false);
    if (!badDigest.ok) assert.equal(badDigest.code, "DIGEST_MISMATCH");

    // Wrong expectedVersion fails with STALE_VERSION
    const staleVer = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_g3_stale",
      clientKind: "remote",
      deviceId: "dev_mobile",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce_g3_stale",
      expectedVersion: 9,
      body: {
        type: "approval.respond",
        approvalId: "apr_race_1",
        decision: "allow",
        digest,
      },
    });
    assert.equal(staleVer.ok, false);
    if (!staleVer.ok) assert.equal(staleVer.code, "STALE_VERSION");

    // Client A (Desktop) approves first -> wins
    const clientA = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_g3_client_a",
      clientKind: "local",
      deviceId: "dev_desktop",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce_g3_client_a",
      expectedVersion: 1,
      body: {
        type: "approval.respond",
        approvalId: "apr_race_1",
        decision: "allow",
        digest,
      },
    });
    assert.equal(clientA.ok, true);

    // Client B (Mobile) races to deny the same approval -> ALREADY_DECIDED
    const clientB = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_g3_client_b",
      clientKind: "remote",
      deviceId: "dev_mobile",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce_g3_client_b",
      expectedVersion: 1,
      body: {
        type: "approval.respond",
        approvalId: "apr_race_1",
        decision: "deny",
        digest,
      },
    });
    assert.equal(clientB.ok, false);
    if (!clientB.ok) assert.equal(clientB.code, "ALREADY_DECIDED");
  } finally {
    await daemon.stop("cleanup");
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("GA Gate 4 (Security & Policy): expiry, remote PTY scope, offline revocation, path traversal, skill escalation, L3 block, and secret redaction", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-ga-gate4-"));
  const daemon = await startDaemon({ stateDir, hostId: "host_gate4" });

  try {
    const ws = daemon.engine.createWorkspace("Security WS");
    const proj = daemon.engine.registerProject({
      workspaceId: ws.id,
      name: "repo",
      kind: "directory",
      rootPath: stateDir,
    });

    // 1. Expired command rejected
    const expiredRes = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_g4_expired",
      clientKind: "local",
      deviceId: "dev_1",
      workspaceId: ws.id,
      issuedAt: "2020-01-01T00:00:00.000Z",
      expiresAt: "2020-01-01T00:01:00.000Z",
      nonce: "nonce_g4_expired",
      body: { type: "task.create", projectId: proj.id, prompt: "Expired" },
    });
    assert.equal(expiredRes.ok, false);
    if (!expiredRes.ok) assert.equal(expiredRes.code, "COMMAND_EXPIRED");

    // 2. Remote client cannot write to PTY without explicit pty:write grant
    const remotePty = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_g4_remote_pty",
      clientKind: "remote",
      deviceId: "dev_phone",
      workspaceId: ws.id,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      nonce: "nonce_g4_remote_pty",
      body: { type: "pty.write", ptyId: "pty_any", dataBase64: "bHMK" },
    });
    assert.equal(remotePty.ok, false);
    if (!remotePty.ok) assert.equal(remotePty.code, "UNAUTHORIZED_SCOPE");

    // 3. PolicyEngine enforces path traversal deny, skill.script approval, and L3 kernel guard
    const policy = new PolicyEngine();
    assert.equal(
      policy.evaluate({
        runId: "r1",
        actionKind: "write",
        targetPath: "../../etc/hosts",
        arguments: {},
      }).effect,
      "deny",
    );
    assert.equal(
      policy.evaluate({ runId: "r1", actionKind: "skill.script", arguments: {} }).effect,
      "require_approval",
    );
    assert.equal(
      classifyAutonomyTier(["crates/runner/src/main.rs"]).automatedModificationAllowed,
      false,
    );

    // 4. Secret redaction in stored tasks and exported diagnostic bundle
    const secretTask = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_g4_secret",
      clientKind: "local",
      deviceId: "dev_1",
      workspaceId: ws.id,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      nonce: "nonce_g4_secret",
      body: {
        type: "task.create",
        projectId: proj.id,
        prompt: "Deploy with sk-proj-supersecretkey1234567890abcdef and API_KEY=topsecretvalue99",
      },
    });
    assert.equal(secretTask.ok, true);
    const diag = createDiagnosticBundle(daemon.storage, { hostId: "host_gate4" });
    const serializedDiag = JSON.stringify(diag);
    assert.equal(serializedDiag.includes("supersecretkey1234567890abcdef"), false);
    assert.equal(serializedDiag.includes("topsecretvalue99"), false);

    // 5. Offline device revocation kills active Noise session and blocks Noise IK reconnect
    const hostKeys = await generateStaticKeyPair();
    const peerKeys = await generateStaticKeyPair();
    const registry = new PeerAuthorizationRegistry();
    registry.authorize({
      deviceId: "dev_stolen",
      label: "Lost Phone",
      surface: "mobile",
      staticPublicKeyBase64: peerKeys.publicKeyBase64,
      fingerprint: peerKeys.fingerprint,
      scopes: ["task:read"],
      pairedAt: new Date().toISOString(),
      revokedAt: null,
    });
    const ikInit = new NoiseIKInitiator(peerKeys, hostKeys.publicKeyRaw);
    const ikResp = new NoiseIKResponder(hostKeys);
    await ikResp.readMessage1(await ikInit.writeMessage1());
    const { completed: hostSess } = await ikResp.writeMessage2();
    registry.onRevoked((id) => {
      if (id === "dev_stolen") hostSess.session.close();
    });
    registry.revoke("dev_stolen");
    assert.equal(hostSess.session.closed, true);
    assert.equal(registry.isAuthorizedFingerprint(peerKeys.fingerprint).reason, "DEVICE_REVOKED");
  } finally {
    await daemon.stop("cleanup");
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("GA Gate 5 (PTY Backpressure & Snapshot Reconnect): ch=0 CONTROL overtakes flooded ch=2 PTY and kipivod restores screen snapshot", async () => {
  const mux = new PriorityMuxScheduler();
  for (let i = 0; i < 100; i += 1) {
    mux.enqueue({
      channel: LinkChannel.STREAM,
      flags: MuxFlags.NONE,
      streamId: 20,
      seq: i,
      payload: new Uint8Array(64).fill(i & 0xff),
    });
  }
  mux.enqueue({
    channel: LinkChannel.CONTROL,
    flags: MuxFlags.FIN,
    streamId: 1,
    seq: 1,
    payload: new TextEncoder().encode("approval.respond"),
  });
  const firstFrame = mux.dequeueNext();
  assert.ok(firstFrame);
  assert.equal(firstFrame.channel, LinkChannel.CONTROL);

  const bin = runnerBinaryPath();
  assert.equal(fs.existsSync(bin), true, `Missing compiled kipivod at ${bin}`);
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-ga-gate5-"));
  const daemon = await startDaemon({ stateDir, runnerBinaryPath: bin, hostId: "host_gate5" });

  try {
    const ws = daemon.engine.createWorkspace("PTY WS");
    const proj = daemon.engine.registerProject({
      workspaceId: ws.id,
      name: "shell",
      kind: "directory",
      rootPath: stateDir,
    });
    const ptyOpen = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_g5_open",
      clientKind: "local",
      deviceId: "dev_1",
      workspaceId: ws.id,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      nonce: "nonce_g5_open",
      body: {
        type: "pty.open",
        projectId: proj.id,
        owner: "human",
        cols: 80,
        rows: 24,
        command: ["/bin/sh", "-c", "printf 'GA_GATE5_SNAPSHOT_OK\\n'; sleep 2"],
      },
    });
    assert.equal(ptyOpen.ok, true);
    if (!ptyOpen.ok) return;
    const ptyId = String(ptyOpen.data.ptyId);
    await daemon.engine.flushOutbox();

    let recovered = false;
    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      daemon.engine.executeCommand({
        v: 1,
        commandId: `cmd_g5_snap_${i}`,
        clientKind: "local",
        deviceId: "dev_1",
        workspaceId: ws.id,
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        nonce: `nonce_g5_snap_${i}`,
        body: { type: "pty.snapshot", ptyId },
      });
      await daemon.engine.flushOutbox();
      if (daemon.engine.getLatestPtySnapshot(ptyId)?.screenText.includes("GA_GATE5_SNAPSHOT_OK")) {
        recovered = true;
        break;
      }
    }
    assert.equal(recovered, true);
  } finally {
    await daemon.stop("cleanup");
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("GA Gate 6 (Backup, Cross-Machine Export/Import Rebinding & FTS5): online backup verifies cleanly and imported workspace downgrades active runs & preserves search", async () => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-ga-gate6-a-"));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-ga-gate6-b-"));
  const daemonA = await startDaemon({ stateDir: dirA, hostId: "host_machine_a" });
  const daemonB = await startDaemon({ stateDir: dirB, hostId: "host_machine_b" });

  try {
    const ws = daemonA.engine.createWorkspace("Migration WS");
    const proj = daemonA.engine.registerProject({
      workspaceId: ws.id,
      name: "payments",
      kind: "directory",
      rootPath: "/Users/alice/src/payments",
    });

    const now = Date.now();
    const taskRes = daemonA.engine.executeCommand({
      v: 1,
      commandId: "cmd_g6_task",
      clientKind: "local",
      deviceId: "dev_a",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce_g6_task",
      body: {
        type: "task.create",
        projectId: proj.id,
        prompt: "Refactor idempotent stripe webhook settlement",
      },
    });
    assert.equal(taskRes.ok, true);
    if (!taskRes.ok) return;

    const runRes = daemonA.engine.executeCommand({
      v: 1,
      commandId: "cmd_g6_run",
      clientKind: "local",
      deviceId: "dev_a",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce_g6_run",
      body: { type: "run.start", mode: "worktree_only", taskId: String(taskRes.data.taskId) },
    });
    assert.equal(runRes.ok, true);
    if (!runRes.ok) return;
    const runId = String(runRes.data.runId);

    // 1. Online SQLite backup + integrity verification
    const backup = await createOnlineBackup(daemonA.storage, {
      outputDir: path.join(dirA, "backups"),
      hostId: "host_machine_a",
    });
    const verified = verifyBackupSnapshot(backup.backupPath);
    assert.equal(verified.ok, true);
    assert.equal(verified.integrityCheck, "ok");

    // 2. Cross-machine workspace export & import with project path rebinding
    const bundle = exportWorkspaceBundle(daemonA.storage, daemonA.fsStorage, {
      workspaceId: ws.id,
      sourceHostId: "host_machine_a",
    });
    const imported = importWorkspaceBundle(
      { storage: daemonB.storage, fsStorage: daemonB.fsStorage },
      bundle,
      {
        targetHostId: "host_machine_b",
        projectPathMap: {
          "/Users/alice/src/payments": "/home/bob/work/payments",
        },
      },
    );
    assert.equal(imported.downgradedRunIds.includes(runId), true);
    assert.equal(imported.remappedProjectIds.includes(proj.id), true);

    const importedProjects = daemonB.storage.projects.list(ws.id);
    assert.equal(importedProjects[0]?.rootPath, "/home/bob/work/payments");
    const importedRun = daemonB.storage.runs.get(runId);
    assert.equal(importedRun?.status, "interrupted");

    // 3. Offline FTS5 search works immediately on Machine B
    const hits = daemonB.storage.search.query({ workspaceId: ws.id, query: "stripe webhook" });
    assert.equal(hits.length > 0, true);
  } finally {
    await daemonA.stop("cleanup a");
    await daemonB.stop("cleanup b");
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});
