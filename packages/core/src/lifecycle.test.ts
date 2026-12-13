import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { StreamChunk } from "@kipivo/protocol/client";
import type {
  Approval,
  ApprovalStatus,
  Checkpoint,
  Project,
  PtySession,
  ReviewComment,
  Run,
  RunStatus,
  Task,
  Workspace,
} from "@kipivo/protocol/domain";
import type { CoreToRunnerMessage, RunnerToCoreMessage } from "@kipivo/protocol/runner";
import {
  buildRunGrantKey,
  KipivoCoreEngine,
  type CommandReceiptPortRecord,
  type HarnessAdapterPort,
  type OutboxPortRecord,
  type RunnerPort,
  type StoragePort,
} from "./index.js";

class InMemoryStorage implements StoragePort {
  getWorkspaceBot() {
    return undefined;
  }
  readonly workspaces = new Map<string, Workspace>();
  readonly projects = new Map<string, Project>();
  readonly tasks = new Map<string, Task>();
  readonly runs = new Map<string, Run>();
  readonly approvals = new Map<string, Approval>();
  readonly checkpoints = new Map<string, Checkpoint>();
  readonly ptys = new Map<string, PtySession>();
  readonly reviews = new Map<string, ReviewComment>();
  readonly receipts = new Map<string, CommandReceiptPortRecord>();
  readonly nonces = new Set<string>();
  readonly events: Array<import("@kipivo/protocol/client").WorkspaceEvent> = [];
  readonly outbox: OutboxPortRecord[] = [];
  #seq = 0;

  runInTransaction<T>(fn: () => T): T {
    return fn();
  }
  insertWorkspace(ws: Workspace) {
    this.workspaces.set(ws.id, ws);
  }
  getWorkspace(id: string) {
    return this.workspaces.get(id) ?? null;
  }
  listWorkspaces() {
    return [...this.workspaces.values()];
  }
  insertProject(project: Project) {
    this.projects.set(project.id, project);
  }
  getProject(id: string) {
    return this.projects.get(id) ?? null;
  }
  listProjects(workspaceId: string) {
    return [...this.projects.values()].filter((p) => p.workspaceId === workspaceId);
  }
  insertTask(task: Task) {
    this.tasks.set(task.id, task);
  }
  getTask(id: string) {
    return this.tasks.get(id) ?? null;
  }
  insertRun(run: Run) {
    this.runs.set(run.id, run);
  }
  getRun(id: string) {
    return this.runs.get(id) ?? null;
  }
  getRunByExecutionId(executionId: string) {
    return [...this.runs.values()].find((r) => r.executionId === executionId) ?? null;
  }
  listRunsByStatuses(statuses: readonly RunStatus[]) {
    return [...this.runs.values()].filter((r) => statuses.includes(r.status));
  }
  updateRunState(
    id: string,
    expectedVersion: number,
    patch: {
      status: RunStatus;
      worktreePath?: string;
      baseSha?: string;
      resolvedProfileName?: string;
      resolvedProvider?: string;
      resolvedModelId?: string;
      updatedAt: string;
    },
  ): Run | null {
    const existing = this.runs.get(id);
    if (!existing || existing.version !== expectedVersion) return null;
    const updated: Run = {
      ...existing,
      status: patch.status,
      ...(patch.worktreePath ? { worktreePath: patch.worktreePath } : {}),
      ...(patch.baseSha ? { baseSha: patch.baseSha } : {}),
      ...(patch.resolvedProfileName ? { resolvedProfileName: patch.resolvedProfileName } : {}),
      ...(patch.resolvedProvider ? { resolvedProvider: patch.resolvedProvider } : {}),
      ...(patch.resolvedModelId ? { resolvedModelId: patch.resolvedModelId } : {}),
      updatedAt: patch.updatedAt,
      version: existing.version + 1,
    };
    this.runs.set(id, updated);
    return updated;
  }
  insertApproval(approval: Approval) {
    this.approvals.set(approval.id, approval);
  }
  listApprovals(workspaceId: string) {
    return [...this.approvals.values()].filter((a) => a.workspaceId === workspaceId);
  }
  getApproval(id: string) {
    return this.approvals.get(id) ?? null;
  }
  resolveApproval(id: string, expectedVersion: number, status: ApprovalStatus, resolvedAt: string) {
    const existing = this.approvals.get(id);
    if (!existing || existing.version !== expectedVersion) return null;
    const updated = { ...existing, status, resolvedAt, version: existing.version + 1 };
    this.approvals.set(id, updated);
    return updated;
  }
  insertCheckpoint(cp: Checkpoint) {
    this.checkpoints.set(cp.id, cp);
  }
  getCheckpoint(id: string) {
    return this.checkpoints.get(id) ?? null;
  }
  insertPtySession(pty: PtySession) {
    this.ptys.set(pty.id, pty);
  }
  listActivePtyIds() {
    return [];
  }
  hasWorkspaceEvent(ws: string, id: string, entity: string) {
    return this.events.some(
      (e) => e.workspaceId === ws && e.eventId === id && e.entityId === entity,
    );
  }
  getPtySession(id: string) {
    return this.ptys.get(id) ?? null;
  }
  updatePtySession(id: string, patch: { cols?: number; rows?: number; active?: boolean }) {
    const existing = this.ptys.get(id);
    if (existing) this.ptys.set(id, { ...existing, ...patch });
  }
  insertReviewComment(comment: ReviewComment) {
    this.reviews.set(comment.id, comment);
  }
  getReviewComment(id: string) {
    return this.reviews.get(id) ?? null;
  }
  listReviewComments(runId: string) {
    return [...this.reviews.values()].filter((r) => r.runId === runId);
  }
  resolveReviewComment(id: string, expectedVersion: number, resolvedAt: string) {
    const existing = this.reviews.get(id);
    if (!existing || existing.version !== expectedVersion) return null;
    const updated: ReviewComment = {
      ...existing,
      status: "resolved",
      resolvedAt,
      version: existing.version + 1,
    };
    this.reviews.set(id, updated);
    return updated;
  }
  getCommandReceipt(commandId: string) {
    return this.receipts.get(commandId) ?? null;
  }
  hasDeviceNonce(deviceId: string, nonce: string) {
    return this.nonces.has(`${deviceId}:${nonce}`);
  }
  insertCommandReceipt(receipt: CommandReceiptPortRecord) {
    this.receipts.set(receipt.commandId, receipt);
    this.nonces.add(`${receipt.deviceId}:${receipt.nonce}`);
  }
  appendWorkspaceEvent(
    event: Omit<import("@kipivo/protocol/client").WorkspaceEvent, "workspaceSeq">,
  ) {
    this.#seq += 1;
    const full = { ...event, workspaceSeq: this.#seq };
    this.events.push(full);
    return full;
  }
  listWorkspaceEventsAfter(workspaceId: string, afterSeq: number, limit = 200) {
    return this.events
      .filter((e) => e.workspaceId === workspaceId && e.workspaceSeq > afterSeq)
      .slice(0, limit);
  }
  enqueueOutbox(dedupeKey: string, kind: string, payload: unknown, nowIso: string) {
    this.outbox.push({
      id: this.outbox.length + 1,
      dedupeKey,
      kind,
      payloadJson: JSON.stringify(payload),
      status: "pending",
      attempts: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }
  listPendingOutbox() {
    return this.outbox.filter((o) => o.status === "pending");
  }
  markOutboxStatus(id: number, status: OutboxPortRecord["status"], nowIso: string) {
    const item = this.outbox.find((o) => o.id === id);
    if (item) {
      item.status = status;
      item.updatedAt = nowIso;
    }
  }
}

class MockRunner implements RunnerPort {
  readonly sent: CoreToRunnerMessage[] = [];
  readonly #msgHandlers = new Set<(m: RunnerToCoreMessage) => void>();
  readonly #disconnectHandlers = new Set<(r: string) => void>();

  async send(message: CoreToRunnerMessage): Promise<void> {
    this.sent.push(message);
  }
  onMessage(handler: (m: RunnerToCoreMessage) => void): () => void {
    this.#msgHandlers.add(handler);
    return () => this.#msgHandlers.delete(handler);
  }
  onDisconnect(handler: (r: string) => void): () => void {
    this.#disconnectHandlers.add(handler);
    return () => this.#disconnectHandlers.delete(handler);
  }
  emitDisconnect(reason: string) {
    for (const h of this.#disconnectHandlers) h(reason);
  }
}

function makeEngine(harness: HarnessAdapterPort, toolTimeoutMs = 5000) {
  const storage = new InMemoryStorage();
  const runner = new MockRunner();
  let idCounter = 0;
  const engine = new KipivoCoreEngine({
    storage,
    runner,
    clock: {
      schedule: (ms, fn) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
      nowMs: () => Date.now(),
      nowIso: () => new Date().toISOString(),
    },
    ids: { next: (prefix) => `${prefix}_${++idCounter}` },
    hash: { sha256Hex: (input) => createHash("sha256").update(input).digest("hex") },
    harness,
    toolTimeoutMs,
  });
  const ws = engine.createWorkspace("Lifecycle WS");
  const proj = engine.registerProject({
    workspaceId: ws.id,
    name: "repo",
    kind: "git",
    rootPath: "/tmp/repo",
  });
  return { engine, storage, runner, ws, proj };
}

test("Core executeHarnessRun clears run grants in try/finally on throw, prevents duplicate execution, and validates run status", async () => {
  let throwOnRun = true;
  const blocker: { resolve: (() => void) | null } = { resolve: null };
  const seenModelRequests: Array<{ profile?: string; mode?: string }> = [];

  const harness: HarnessAdapterPort = {
    name: "fault-harness",
    async runSession(ctx) {
      seenModelRequests.push({
        ...(ctx.modelProfile ? { profile: ctx.modelProfile } : {}),
        ...(ctx.modelSelectionMode ? { mode: ctx.modelSelectionMode } : {}),
      });
      if (throwOnRun) {
        throw new Error("Simulated provider 500 failure");
      }
      await new Promise<void>((resolve) => {
        blocker.resolve = resolve;
      });
      return {
        summary: "completed ok",
        resolvedProfileName: "anthropic-fallback",
        resolvedProvider: "anthropic",
        resolvedModelId: "claude-sonnet-4-5",
      };
    },
  };

  const { engine, storage, ws, proj } = makeEngine(harness);
  const nowIso = new Date().toISOString();
  const expIso = new Date(Date.now() + 60_000).toISOString();

  const t1 = engine.executeCommand({
    v: 1,
    commandId: "c_t1",
    clientKind: "local",
    deviceId: "d1",
    workspaceId: ws.id,
    issuedAt: nowIso,
    expiresAt: expIso,
    nonce: "nonce_t1_0001",
    body: {
      type: "task.create",
      projectId: proj.id,
      prompt: "Audit grants",
      modelProfile: "anthropic-fallback",
      modelSelectionMode: "pinned",
    },
  });
  assert.equal(t1.ok, true);
  const taskId = String(t1.ok ? t1.data.taskId : "");
  const task = storage.getTask(taskId);
  assert.equal(task?.modelProfile, "anthropic-fallback");
  assert.equal(task?.modelSelectionMode, "pinned");

  const r1 = engine.executeCommand({
    v: 1,
    commandId: "c_r1",
    clientKind: "local",
    deviceId: "d1",
    workspaceId: ws.id,
    issuedAt: nowIso,
    expiresAt: expIso,
    nonce: "nonce_r1_0001",
    body: { type: "run.start", taskId },
  });
  assert.equal(r1.ok, true);
  const runId = String(r1.ok ? r1.data.runId : "");

  // Seed a run-scoped policy grant and prove it is cleared even when runSession throws!
  engine.policy.grantForRun(
    runId,
    buildRunGrantKey({ actionKind: "bash", arguments: { cmd: "npm test" } }),
  );
  assert.equal(
    engine.policy.evaluate({ runId, actionKind: "bash", arguments: { cmd: "npm test" } }).effect,
    "allow",
  );

  await assert.rejects(() => engine.executeHarnessRun(runId), /Simulated provider 500 failure/);

  // After failure, run-scoped grant MUST have been cleared by finally
  assert.equal(
    engine.policy.evaluate({ runId, actionKind: "bash", arguments: { cmd: "npm test" } }).effect,
    "require_approval",
  );

  // Now test duplicate execution guard + resolved model persistence
  throwOnRun = false;
  const inflight = engine.executeHarnessRun(runId);
  await assert.rejects(() => engine.executeHarnessRun(runId), /already executing/);
  blocker.resolve?.();
  const res = await inflight;
  assert.equal(res.resolvedProvider, "anthropic");
  assert.equal(res.resolvedModelId, "claude-sonnet-4-5");
  const updatedRun = storage.getRun(runId);
  assert.equal(updatedRun?.resolvedProfileName, "anthropic-fallback");
  assert.equal(updatedRun?.resolvedProvider, "anthropic");
  assert.equal(updatedRun?.resolvedModelId, "claude-sonnet-4-5");
  assert.equal(seenModelRequests[0]?.profile, "anthropic-fallback");
  assert.equal(seenModelRequests[0]?.mode, "pinned");

  // Terminal run status cannot be executed
  storage.updateRunState(runId, updatedRun!.version, {
    status: "cancelled",
    updatedAt: new Date().toISOString(),
  });
  await assert.rejects(
    () => engine.executeHarnessRun(runId),
    /cannot execute in status "cancelled"/,
  );
});

test("Core run.cancel aborts Harness signal and Runner disconnect releases pending tool Promises immediately", async () => {
  let deliveries = 0;
  let observedAborted = false;
  const chunks: StreamChunk[] = [];

  const harness: HarnessAdapterPort = {
    name: "disconnect-and-cancel",
    steerRun() {
      deliveries++;
      return deliveries === 1;
    },
    async runSession(ctx) {
      ctx.emitStreamChunk("token.delta", { delta: "working" });
      if (ctx.task.prompt === "disconnect-case") {
        // Trigger a read tool that waits on Runner; Runner will disconnect mid-flight!
        const toolRes = await ctx.executeTool({
          toolName: "read",
          arguments: { path: "README.md" },
          targetPath: "README.md",
        });
        return { summary: `tool_ok=${String(toolRes.ok)} out=${toolRes.outputJson}` };
      }

      // Cancel case: wait until signal aborts
      await new Promise<void>((resolve) => {
        if (ctx.signal.aborted) {
          observedAborted = true;
          resolve();
          return;
        }
        ctx.signal.addEventListener(
          "abort",
          () => {
            observedAborted = true;
            resolve();
          },
          { once: true },
        );
      });
      return { summary: "aborted-cleanly" };
    },
  };

  const { engine, storage, runner, ws, proj } = makeEngine(harness, 5000);
  engine.onStreamChunk((c) => chunks.push(c));

  const nowIso = new Date().toISOString();
  const expIso = new Date(Date.now() + 60_000).toISOString();

  // Case 1: Runner disconnects while tool call is pending -> resolves cleanly instead of hanging!
  const tDisc = engine.executeCommand({
    v: 1,
    commandId: "c_td",
    clientKind: "local",
    deviceId: "d1",
    workspaceId: ws.id,
    issuedAt: nowIso,
    expiresAt: expIso,
    nonce: "nonce_td_0001",
    body: { type: "task.create", projectId: proj.id, prompt: "disconnect-case" },
  });
  const rDisc = engine.executeCommand({
    v: 1,
    commandId: "c_rd",
    clientKind: "local",
    deviceId: "d1",
    workspaceId: ws.id,
    issuedAt: nowIso,
    expiresAt: expIso,
    nonce: "nonce_rd_0001",
    body: { type: "run.start", taskId: String(tDisc.ok ? tDisc.data.taskId : "") },
  });
  const discRunId = String(rDisc.ok ? rDisc.data.runId : "");
  const discPromise = engine.executeHarnessRun(discRunId);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    runner.sent.some((m) => m.type === "tool.exec"),
    true,
  );
  runner.emitDisconnect("SIGKILL simulated crash");
  const discResult = await discPromise;
  assert.match(discResult.summary, /tool_ok=false/);
  assert.match(discResult.summary, /Runner disconnected/);
  assert.equal(chunks[0]?.workspaceId, ws.id);
  assert.equal(chunks[0]?.runId, discRunId);

  // Case 2: run.cancel propagates AbortSignal into active Harness session
  const tCancel = engine.executeCommand({
    v: 1,
    commandId: "c_tc",
    clientKind: "local",
    deviceId: "d1",
    workspaceId: ws.id,
    issuedAt: nowIso,
    expiresAt: expIso,
    nonce: "nonce_tc_0001",
    body: { type: "task.create", projectId: proj.id, prompt: "cancel-case" },
  });
  const rCancel = engine.executeCommand({
    v: 1,
    commandId: "c_rc",
    clientKind: "local",
    deviceId: "d1",
    workspaceId: ws.id,
    issuedAt: nowIso,
    expiresAt: expIso,
    nonce: "nonce_rc_0001",
    body: { type: "run.start", taskId: String(tCancel.ok ? tCancel.data.taskId : "") },
  });
  const cancelRunId = String(rCancel.ok ? rCancel.data.runId : "");
  // This fixture has no daemon claim callback. Simulate the claimed session.
  const pending = storage.getRun(cancelRunId)!;
  assert.equal(steer("before-claim").ok, false);
  storage.runs.set(cancelRunId, { ...pending, status: "running", harnessState: "running" });
  const cancelPromise = engine.executeHarnessRun(cancelRunId);
  await new Promise((r) => setTimeout(r, 20));
  function steer(id: string, expectedVersion?: number) {
    return engine.executeCommand({
      v: 1,
      commandId: id,
      clientKind: "local",
      deviceId: "d1",
      workspaceId: ws.id,
      issuedAt: nowIso,
      expiresAt: expIso,
      nonce: "nonce_steer_" + id,
      expectedVersion,
      body: { type: "run.steer", runId: cancelRunId, message: "Review first", mode: "queue" },
    });
  }
  const accepted = steer("live");
  assert.ok(accepted.ok && accepted.data.directiveReceived === true);
  const replay = steer("live");
  assert.ok(replay.ok && replay.replayed && replay.data.directiveReceived === undefined);
  const missed = steer("closed");
  assert.ok(missed.ok && missed.data.directiveReceived === false);
  assert.equal(deliveries, 2);
  assert.equal(steer("changed", 9999).ok, false);
  const cancelCmd = engine.executeCommand({
    v: 1,
    commandId: "c_cancel",
    clientKind: "local",
    deviceId: "d1",
    workspaceId: ws.id,
    issuedAt: nowIso,
    expiresAt: expIso,
    nonce: "nonce_cancel_0001",
    body: { type: "run.cancel", runId: cancelRunId, reason: "user abort" },
  });
  assert.equal(cancelCmd.ok, true);
  assert.equal(steer("cancelled").ok, false);
  await cancelPromise;
  assert.equal(observedAborted, true);
});

test("Core multi-workspace concurrent fault injection: cancel mid-approval, tool timeout, throw cleanup, zero cross-workspace stream leakage", async () => {
  const streamedChunks: StreamChunk[] = [];
  const harness: HarnessAdapterPort = {
    name: "stress-fault-harness",
    async runSession(ctx) {
      ctx.emitStreamChunk("token.delta", { delta: `ws=${ctx.run.workspaceId}` });
      if (ctx.task.prompt === "throw") {
        throw new Error("boom");
      }
      if (ctx.task.prompt === "await-approval") {
        const res = await ctx.executeTool({
          toolName: "bash",
          arguments: { cmd: "rm -rf /tmp/nonexistent-safe" },
        });
        return { summary: `approval_tool_ok=${String(res.ok)}` };
      }
      if (ctx.task.prompt === "timeout-tool") {
        const res = await ctx.executeTool({
          toolName: "read",
          arguments: { path: "slow.txt" },
          targetPath: "slow.txt",
        });
        return { summary: `timeout_ok=${String(res.ok)} ${res.outputJson}` };
      }
      return {
        summary: `ok:${ctx.run.id}`,
        resolvedProfileName: "openai-primary",
        resolvedProvider: "openai",
        resolvedModelId: "gpt-5-codex",
      };
    },
  };

  const { engine } = makeEngine(harness, 40);
  engine.onStreamChunk((chunk) => streamedChunks.push(chunk));

  const workspaces = [
    engine.createWorkspace("WS-1"),
    engine.createWorkspace("WS-2"),
    engine.createWorkspace("WS-3"),
  ];
  const projects = workspaces.map((ws, i) =>
    engine.registerProject({
      workspaceId: ws.id,
      name: `repo-${i}`,
      kind: "git",
      rootPath: `/tmp/repo-${i}`,
    }),
  );

  const nowIso = new Date().toISOString();
  const expIso = new Date(Date.now() + 60_000).toISOString();
  let seq = 0;
  const spawnRun = (wsIdx: number, prompt: string) => {
    seq += 1;
    const ws = workspaces[wsIdx]!;
    const proj = projects[wsIdx]!;
    const t = engine.executeCommand({
      v: 1,
      commandId: `cmd_s_t_${seq}`,
      clientKind: "local",
      deviceId: "d1",
      workspaceId: ws.id,
      issuedAt: nowIso,
      expiresAt: expIso,
      nonce: `nonce_s_t_${seq}_0001`,
      body: { type: "task.create", projectId: proj.id, prompt },
    });
    const r = engine.executeCommand({
      v: 1,
      commandId: `cmd_s_r_${seq}`,
      clientKind: "local",
      deviceId: "d1",
      workspaceId: ws.id,
      issuedAt: nowIso,
      expiresAt: expIso,
      nonce: `nonce_s_r_${seq}_0001`,
      body: { type: "run.start", taskId: String(t.ok ? t.data.taskId : "") },
    });
    return { wsId: ws.id, runId: String(r.ok ? r.data.runId : "") };
  };

  const okRuns = [0, 1, 2, 0, 1, 2].map((idx) => spawnRun(idx, "normal"));
  const throwRun = spawnRun(0, "throw");
  const approvalRun = spawnRun(1, "await-approval");
  const timeoutRun = spawnRun(2, "timeout-tool");

  // Seed grant on throwRun to verify cleanup under concurrent pressure
  engine.policy.grantForRun(
    throwRun.runId,
    buildRunGrantKey({ actionKind: "bash", arguments: { cmd: "echo hi" } }),
  );

  const okPromises = okRuns.map((r) => engine.executeHarnessRun(r.runId));
  const throwPromise = engine.executeHarnessRun(throwRun.runId).catch((e: Error) => e.message);
  const approvalPromise = engine.executeHarnessRun(approvalRun.runId);
  const timeoutPromise = engine.executeHarnessRun(timeoutRun.runId);

  // Cancel approvalRun while it is blocked awaiting human approval
  await new Promise((r) => setTimeout(r, 15));
  const cancelRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_cancel_apr",
    clientKind: "local",
    deviceId: "d1",
    workspaceId: approvalRun.wsId,
    issuedAt: nowIso,
    expiresAt: expIso,
    nonce: "nonce_cancel_apr_0001",
    body: { type: "run.cancel", runId: approvalRun.runId, reason: "cancel mid-approval" },
  });
  assert.equal(cancelRes.ok, true);

  const [okResults, throwMsg, approvalRes, timeoutRes] = await Promise.all([
    Promise.all(okPromises),
    throwPromise,
    approvalPromise,
    timeoutPromise,
  ]);

  assert.equal(okResults.length, 6);
  assert.equal(throwMsg, "boom");
  assert.equal(approvalRes.summary, "approval_tool_ok=false");
  assert.match(timeoutRes.summary, /timed out/);

  // Grant on throwRun was cleared in finally
  assert.equal(
    engine.policy.evaluate({
      runId: throwRun.runId,
      actionKind: "bash",
      arguments: { cmd: "echo hi" },
    }).effect,
    "require_approval",
  );

  // Every emitted StreamChunk carries its matching workspaceId
  assert.equal(streamedChunks.length, 9);
  for (const chunk of streamedChunks) {
    assert.equal((chunk.payload as { delta: string }).delta, `ws=${chunk.workspaceId}`);
    assert.ok(chunk.runId);
  }
});
