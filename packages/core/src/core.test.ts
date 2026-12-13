import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { WorkspaceEvent } from "@kipivo/protocol/client";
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
  KipivoCoreEngine,
  parseSkillDocument,
  PolicyEngine,
  redactSecrets,
  SkillRegistry,
  type ClockPort,
  type CommandReceiptPortRecord,
  type HarnessAdapterPort,
  type HashPort,
  type IdGeneratorPort,
  type OutboxPortRecord,
  type RunnerPort,
  type StoragePort,
} from "./index.js";

class InMemoryStorage implements StoragePort {
  getWorkspaceBot() {
    return undefined;
  }
  workspaces = new Map<string, Workspace>();
  projects = new Map<string, Project>();
  tasks = new Map<string, Task>();
  runs = new Map<string, Run>();
  approvals = new Map<string, Approval>();
  checkpoints = new Map<string, Checkpoint>();
  ptys = new Map<string, PtySession>();
  reviewComments = new Map<string, ReviewComment>();
  receipts = new Map<string, CommandReceiptPortRecord>();
  events: WorkspaceEvent[] = [];
  seqByWorkspace = new Map<string, number>();
  outbox: OutboxPortRecord[] = [];
  outboxId = 0;

  runInTransaction<T>(fn: () => T): T {
    return fn();
  }
  insertWorkspace(ws: Workspace): void {
    this.workspaces.set(ws.id, ws);
  }
  getWorkspace(id: string): Workspace | null {
    return this.workspaces.get(id) ?? null;
  }
  listWorkspaces(): Workspace[] {
    return [...this.workspaces.values()];
  }
  insertProject(project: Project): void {
    this.projects.set(project.id, project);
  }
  getProject(id: string): Project | null {
    return this.projects.get(id) ?? null;
  }
  listProjects(workspaceId: string): Project[] {
    return [...this.projects.values()].filter((p) => p.workspaceId === workspaceId);
  }
  insertTask(task: Task): void {
    this.tasks.set(task.id, task);
  }
  getTask(id: string): Task | null {
    return this.tasks.get(id) ?? null;
  }
  insertRun(run: Run): void {
    this.runs.set(run.id, run);
  }
  getRun(id: string): Run | null {
    return this.runs.get(id) ?? null;
  }
  getRunByExecutionId(executionId: string): Run | null {
    return [...this.runs.values()].find((r) => r.executionId === executionId) ?? null;
  }
  listRunsByStatuses(statuses: readonly RunStatus[]): Run[] {
    return [...this.runs.values()].filter((r) => statuses.includes(r.status));
  }
  updateRunState(
    id: string,
    expectedVersion: number,
    patch: { status: RunStatus; worktreePath?: string; baseSha?: string; updatedAt: string },
  ): Run | null {
    const existing = this.runs.get(id);
    if (!existing || existing.version !== expectedVersion) return null;
    const updated: Run = {
      ...existing,
      status: patch.status,
      ...(patch.worktreePath ? { worktreePath: patch.worktreePath } : {}),
      ...(patch.baseSha ? { baseSha: patch.baseSha } : {}),
      updatedAt: patch.updatedAt,
      version: existing.version + 1,
    };
    this.runs.set(id, updated);
    return updated;
  }
  insertApproval(approval: Approval): void {
    this.approvals.set(approval.id, approval);
  }
  listApprovals(workspaceId: string) {
    return [...this.approvals.values()].filter((a) => a.workspaceId === workspaceId);
  }
  getApproval(id: string): Approval | null {
    return this.approvals.get(id) ?? null;
  }
  resolveApproval(
    id: string,
    expectedVersion: number,
    status: ApprovalStatus,
    resolvedAt: string,
  ): Approval | null {
    const existing = this.approvals.get(id);
    if (!existing || existing.version !== expectedVersion || existing.status !== "pending") {
      return null;
    }
    const updated: Approval = {
      ...existing,
      status,
      resolvedAt,
      version: existing.version + 1,
    };
    this.approvals.set(id, updated);
    return updated;
  }
  insertCheckpoint(checkpoint: Checkpoint): void {
    this.checkpoints.set(checkpoint.id, checkpoint);
  }
  getCheckpoint(id: string): Checkpoint | null {
    return this.checkpoints.get(id) ?? null;
  }
  insertPtySession(pty: PtySession): void {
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
  getPtySession(id: string): PtySession | null {
    return this.ptys.get(id) ?? null;
  }
  updatePtySession(id: string, patch: { cols?: number; rows?: number; active?: boolean }): void {
    const existing = this.ptys.get(id);
    if (!existing) return;
    this.ptys.set(id, { ...existing, ...patch });
  }
  insertReviewComment(comment: ReviewComment): void {
    this.reviewComments.set(comment.id, comment);
  }
  getReviewComment(id: string): ReviewComment | null {
    return this.reviewComments.get(id) ?? null;
  }
  listReviewComments(runId: string): ReviewComment[] {
    return [...this.reviewComments.values()].filter((c) => c.runId === runId);
  }
  resolveReviewComment(
    id: string,
    expectedVersion: number,
    resolvedAt: string,
  ): ReviewComment | null {
    const existing = this.reviewComments.get(id);
    if (!existing || existing.version !== expectedVersion || existing.status !== "open") {
      return null;
    }
    const updated: ReviewComment = {
      ...existing,
      status: "resolved",
      resolvedAt,
      version: existing.version + 1,
    };
    this.reviewComments.set(id, updated);
    return updated;
  }
  getCommandReceipt(commandId: string): CommandReceiptPortRecord | null {
    return this.receipts.get(commandId) ?? null;
  }
  hasDeviceNonce(deviceId: string, nonce: string): boolean {
    return [...this.receipts.values()].some((r) => r.deviceId === deviceId && r.nonce === nonce);
  }
  insertCommandReceipt(receipt: CommandReceiptPortRecord): void {
    this.receipts.set(receipt.commandId, receipt);
  }
  appendWorkspaceEvent(event: Omit<WorkspaceEvent, "workspaceSeq">): WorkspaceEvent {
    const nextSeq = (this.seqByWorkspace.get(event.workspaceId) ?? 0) + 1;
    this.seqByWorkspace.set(event.workspaceId, nextSeq);
    const full: WorkspaceEvent = { ...event, workspaceSeq: nextSeq };
    this.events.push(full);
    return full;
  }
  listWorkspaceEventsAfter(workspaceId: string, afterSeq: number, limit = 200): WorkspaceEvent[] {
    return this.events
      .filter((e) => e.workspaceId === workspaceId && e.workspaceSeq > afterSeq)
      .slice(0, limit);
  }
  enqueueOutbox(dedupeKey: string, kind: string, payload: unknown, nowIso: string): void {
    if (this.outbox.some((o) => o.dedupeKey === dedupeKey)) return;
    this.outboxId += 1;
    this.outbox.push({
      id: this.outboxId,
      dedupeKey,
      kind,
      payloadJson: JSON.stringify(payload),
      status: "pending",
      attempts: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }
  listPendingOutbox(): OutboxPortRecord[] {
    return this.outbox.filter((o) => o.status === "pending");
  }
  markOutboxStatus(id: number, status: OutboxPortRecord["status"], nowIso: string): void {
    const item = this.outbox.find((o) => o.id === id);
    if (item) {
      item.status = status;
      item.attempts += 1;
      item.updatedAt = nowIso;
    }
  }
}

class FakeRunner implements RunnerPort {
  sent: CoreToRunnerMessage[] = [];
  handlers = new Set<(msg: RunnerToCoreMessage) => void>();

  async send(message: CoreToRunnerMessage): Promise<void> {
    this.sent.push(message);
  }
  onMessage(handler: (message: RunnerToCoreMessage) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }
  emit(msg: RunnerToCoreMessage): void {
    for (const h of this.handlers) h(msg);
  }
}

function createDeps(harness?: HarnessAdapterPort) {
  let now = Date.parse("2026-12-11T08:00:00.000Z");
  const clock: ClockPort = {
    schedule: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    nowMs: () => now,
    nowIso: () => new Date(now).toISOString(),
  };
  let seq = 0;
  const ids: IdGeneratorPort = {
    next: (prefix) => `${prefix}_${++seq}`,
  };
  const hash: HashPort = {
    sha256Hex: (input) => createHash("sha256").update(input).digest("hex"),
  };
  const storage = new InMemoryStorage();
  const runner = new FakeRunner();
  const engine = new KipivoCoreEngine({ storage, runner, clock, ids, hash, harness });
  return {
    engine,
    storage,
    runner,
    clock,
    advanceMs: (ms: number) => {
      now += ms;
    },
  };
}

test("idempotent commandId, optimistic concurrency, digest checks, and reconciliation work end-to-end", async () => {
  const { engine, storage, runner } = createDeps();
  const ws = engine.createWorkspace("Dev");
  const proj = engine.registerProject({
    workspaceId: ws.id,
    name: "kipivo",
    kind: "git",
    rootPath: "/repo/kipivo",
  });

  const taskCmd = {
    v: 1 as const,
    commandId: "cmd_task_1",
    clientKind: "local" as const,
    deviceId: "host-local-cli",
    workspaceId: ws.id,
    issuedAt: "2026-12-11T08:00:00.000Z",
    expiresAt: "2026-12-11T08:10:00.000Z",
    nonce: "nonce-task-0001",
    body: {
      type: "task.create" as const,
      projectId: proj.id,
      prompt: "Fix bug with sk-123456789012345678901234",
    },
  };
  const first = engine.executeCommand(taskCmd);
  assert.equal(first.ok, true);
  assert.equal(first.replayed, false);

  const duplicate = engine.executeCommand(taskCmd);
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.replayed, true);
  assert.equal(storage.tasks.size, 1);

  const taskId = String(first.data.taskId);
  assert.equal(storage.getTask(taskId)?.prompt.includes("[REDACTED]"), true);

  const startRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_run_1",
    clientKind: "local",
    deviceId: "host-local-cli",
    workspaceId: ws.id,
    issuedAt: "2026-12-11T08:00:00.000Z",
    expiresAt: "2026-12-11T08:10:00.000Z",
    nonce: "nonce-run-0001",
    body: { type: "run.start", taskId },
  });
  assert.equal(startRes.ok, true);
  assert.equal(await engine.flushOutbox(), 1);
  assert.equal(runner.sent[0]?.type, "execution.start");

  const runId = String(startRes.data.runId);
  const executionId = String(startRes.data.executionId);
  runner.emit({
    type: "execution.accepted",
    executionId,
    worktreePath: "/tmp/wt/1",
    acceptedAt: "2026-12-11T08:00:01.000Z",
  });
  assert.equal(storage.getRun(runId)?.status, "running");

  const digest = "b".repeat(64);
  runner.emit({
    type: "approval.requested",
    executionId,
    approvalId: "apr_runner_1",
    actionKind: "bash",
    summary: "Run tests",
    digest,
  });
  assert.equal(storage.getRun(runId)?.status, "awaiting_approval");

  const wrongDigest = engine.executeCommand({
    v: 1,
    commandId: "cmd_apr_bad",
    clientKind: "local",
    deviceId: "host-local-cli",
    workspaceId: ws.id,
    issuedAt: "2026-12-11T08:00:02.000Z",
    expiresAt: "2026-12-11T08:10:00.000Z",
    nonce: "nonce-apr-bad-1",
    body: {
      type: "approval.respond",
      approvalId: "apr_runner_1",
      decision: "allow",
      digest: "c".repeat(64),
    },
  });
  assert.equal(wrongDigest.ok, false);
  assert.equal(wrongDigest.code, "DIGEST_MISMATCH");

  const approved = engine.executeCommand({
    v: 1,
    commandId: "cmd_apr_ok",
    clientKind: "local",
    deviceId: "host-local-cli",
    workspaceId: ws.id,
    issuedAt: "2026-12-11T08:00:02.000Z",
    expiresAt: "2026-12-11T08:10:00.000Z",
    nonce: "nonce-apr-ok-1",
    expectedVersion: 1,
    body: {
      type: "approval.respond",
      approvalId: "apr_runner_1",
      decision: "allow",
      digest,
    },
  });
  assert.equal(approved.ok, true);

  const concurrentSecond = engine.executeCommand({
    v: 1,
    commandId: "cmd_apr_race",
    clientKind: "remote",
    deviceId: "mobile_1",
    workspaceId: ws.id,
    issuedAt: "2026-12-11T08:00:02.000Z",
    expiresAt: "2026-12-11T08:10:00.000Z",
    nonce: "nonce-apr-race-1",
    expectedVersion: 1,
    body: {
      type: "approval.respond",
      approvalId: "apr_runner_1",
      decision: "deny",
      digest,
    },
  });
  assert.equal(concurrentSecond.ok, false);
  assert.equal(concurrentSecond.code, "ALREADY_DECIDED");

  runner.emit({
    type: "execution.reconcile.result",
    entries: [{ executionId, state: "unknown", lastSpoolSeq: 3 }],
  });
  assert.equal(storage.getRun(runId)?.status, "unknown");
});

test("HarnessAdapter tool calls pass through PolicyEngine -> Approval(digest) -> RunnerPort", async () => {
  const fakeHarness: HarnessAdapterPort = {
    name: "fake-pi",
    async runSession(ctx) {
      const res = await ctx.executeTool({
        toolName: "bash",
        arguments: { cmd: "pnpm test" },
      });
      return { summary: `tool ok=${res.ok}` };
    },
  };

  const { engine, storage, runner } = createDeps(fakeHarness);
  const ws = engine.createWorkspace("Harness");
  const proj = engine.registerProject({
    workspaceId: ws.id,
    name: "kipivo",
    kind: "git",
    rootPath: "/repo/kipivo",
  });
  const taskRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_h_1",
    clientKind: "local",
    deviceId: "host-local-cli",
    workspaceId: ws.id,
    issuedAt: "2026-12-11T08:00:00.000Z",
    expiresAt: "2026-12-11T08:10:00.000Z",
    nonce: "nonce-h-0001",
    body: { type: "task.create", projectId: proj.id, prompt: "Run tests via pi" },
  });
  assert.equal(taskRes.ok, true);
  const runRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_h_2",
    clientKind: "local",
    deviceId: "host-local-cli",
    workspaceId: ws.id,
    issuedAt: "2026-12-11T08:00:00.000Z",
    expiresAt: "2026-12-11T08:10:00.000Z",
    nonce: "nonce-h-0002",
    body: { type: "run.start", taskId: String(taskRes.data.taskId) },
  });
  assert.equal(runRes.ok, true);
  const runId = String(runRes.data.runId);
  const executionId = String(runRes.data.executionId);
  runner.emit({
    type: "execution.accepted",
    executionId,
    worktreePath: "/tmp/wt/2",
    acceptedAt: "2026-12-11T08:00:01.000Z",
  });

  const harnessPromise = engine.executeHarnessRun(runId);

  const pendingApprovals = [...storage.approvals.values()];
  assert.equal(pendingApprovals.length, 1);
  const apr = pendingApprovals[0]!;

  const approveRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_h_3",
    clientKind: "local",
    deviceId: "host-local-cli",
    workspaceId: ws.id,
    issuedAt: "2026-12-11T08:00:02.000Z",
    expiresAt: "2026-12-11T08:10:00.000Z",
    nonce: "nonce-h-0003",
    body: {
      type: "approval.respond",
      approvalId: apr.id,
      decision: "allow",
      digest: apr.digest,
      scopeGrant: "run",
    },
  });
  assert.equal(approveRes.ok, true);

  await new Promise((resolve) => setTimeout(resolve, 10));
  const toolExecMsg = runner.sent.find((m) => m.type === "tool.exec");
  assert.ok(toolExecMsg && toolExecMsg.type === "tool.exec");

  runner.emit({
    type: "tool.result",
    executionId,
    callId: toolExecMsg.callId,
    ok: true,
    outputJson: '{"exitCode":0}',
    durationMs: 12,
  });

  const result = await harnessPromise;
  assert.equal(result.summary, "tool ok=true");
});

test("PolicyEngine enforces L3 immutable kernel paths, SkillRegistry resolves 3-tier precedence, and redactSecrets scrubs keys", () => {
  const policy = new PolicyEngine();
  assert.equal(
    policy.evaluate({ runId: "r1", actionKind: "write", targetPath: "SOUL.md", arguments: {} })
      .effect,
    "require_approval",
  );
  assert.equal(
    policy.evaluate({
      runId: "r1",
      actionKind: "write",
      targetPath: "../etc/passwd",
      arguments: {},
    }).effect,
    "deny",
  );
  assert.equal(
    policy.evaluate({ runId: "r1", actionKind: "skill.script", arguments: {} }).effect,
    "require_approval",
  );

  const registry = new SkillRegistry();
  registry.register(
    parseSkillDocument({
      sourcePath: "/builtin/deploy/SKILL.md",
      scope: "builtin",
      rawContent: "---\nname: deploy\ndescription: Builtin deploy\n---\nBuiltin steps",
    }),
  );
  registry.register(
    parseSkillDocument({
      sourcePath: "/repo/.agents/skills/deploy/SKILL.md",
      scope: "project",
      rawContent: "---\nname: deploy\ndescription: Project deploy\n---\nProject steps",
    }),
  );
  assert.equal(registry.get("deploy")?.scope, "project");
  assert.equal(registry.get("deploy")?.body, "Project steps");

  const scrubbed = redactSecrets(
    "token=Bearer eyJhbGciOiJIUzI1NiJ9.abcdefg.123456 API_KEY=supersecretvalue123",
  );
  assert.equal(scrubbed.includes("eyJhbGci"), false);
  assert.equal(scrubbed.includes("supersecretvalue123"), false);
});

test("review.comment.add persists line-range annotation, optionally steers run, and resolve enforces optimistic concurrency", () => {
  const { engine, storage, clock } = createDeps();
  const ws = engine.createWorkspace("Review WS");
  const project = engine.registerProject({
    workspaceId: ws.id,
    name: "app",
    kind: "git",
    rootPath: "/tmp/app",
  });

  const taskRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_rev_task",
    clientKind: "local",
    deviceId: "dev_1",
    workspaceId: ws.id,
    issuedAt: clock.nowIso(),
    expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
    nonce: "nonce_rev_task_01",
    body: { type: "task.create", projectId: project.id, prompt: "Add auth guard" },
  });
  assert.equal(taskRes.ok, true);
  if (!taskRes.ok) return;

  const runRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_rev_run",
    clientKind: "local",
    deviceId: "dev_1",
    workspaceId: ws.id,
    issuedAt: clock.nowIso(),
    expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
    nonce: "nonce_rev_run_01",
    body: { type: "run.start", taskId: String(taskRes.data.taskId) },
  });
  assert.equal(runRes.ok, true);
  if (!runRes.ok) return;
  const runId = String(runRes.data.runId);

  const addRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_rev_add",
    clientKind: "remote",
    deviceId: "dev_phone",
    workspaceId: ws.id,
    issuedAt: clock.nowIso(),
    expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
    nonce: "nonce_rev_add_01",
    body: {
      type: "review.comment.add",
      runId,
      file: "src/auth.ts",
      lineStart: 45,
      lineEnd: 42,
      hunkHash: "hunk_abc123",
      body: "Use constant-time compare and drop API_KEY=supersecretvalue999",
      steerRun: true,
      steerMode: "interrupt",
    },
  });
  assert.equal(addRes.ok, true);
  if (!addRes.ok) return;
  assert.equal(addRes.data.steered, true);
  const commentId = String(addRes.data.commentId);

  const comments = storage.listReviewComments(runId);
  assert.equal(comments.length, 1);
  assert.equal(comments[0]?.lineStart, 42);
  assert.equal(comments[0]?.lineEnd, 45);
  assert.equal(comments[0]?.body.includes("supersecretvalue999"), false);

  const events = storage.listWorkspaceEventsAfter(ws.id, 0);
  const steerEv = events.find((e) => e.kind === "run.steered");
  assert.ok(steerEv);
  assert.equal(
    String((steerEv.payload as { message: string }).message).includes(
      "[Review src/auth.ts:L42-L45 #hunk_abc123]",
    ),
    true,
  );

  // Stale version rejected
  const staleRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_rev_resolve_stale",
    clientKind: "local",
    deviceId: "dev_1",
    workspaceId: ws.id,
    issuedAt: clock.nowIso(),
    expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
    nonce: "nonce_rev_stale_01",
    expectedVersion: 99,
    body: { type: "review.comment.resolve", commentId },
  });
  assert.equal(staleRes.ok, false);
  if (!staleRes.ok) {
    assert.equal(staleRes.code, "STALE_VERSION");
  }

  // Resolve succeeds
  const resolveRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_rev_resolve_ok",
    clientKind: "local",
    deviceId: "dev_1",
    workspaceId: ws.id,
    issuedAt: clock.nowIso(),
    expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
    nonce: "nonce_rev_ok_01",
    expectedVersion: 1,
    body: { type: "review.comment.resolve", commentId },
  });
  assert.equal(resolveRes.ok, true);

  // Double resolve returns ALREADY_DECIDED
  const dupRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_rev_resolve_dup",
    clientKind: "local",
    deviceId: "dev_1",
    workspaceId: ws.id,
    issuedAt: clock.nowIso(),
    expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
    nonce: "nonce_rev_dup_01",
    body: { type: "review.comment.resolve", commentId },
  });
  assert.equal(dupRes.ok, false);
  if (!dupRes.ok) {
    assert.equal(dupRes.code, "ALREADY_DECIDED");
  }
});

test("run.fork creates child run in Run DAG pinned to checkpoint commitSha", () => {
  const { engine, storage, clock } = createDeps();
  const ws = engine.createWorkspace("Fork WS");
  const project = engine.registerProject({
    workspaceId: ws.id,
    name: "app",
    kind: "git",
    rootPath: "/tmp/app",
  });
  const taskRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_fork_task",
    clientKind: "local",
    deviceId: "dev_1",
    workspaceId: ws.id,
    issuedAt: clock.nowIso(),
    expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
    nonce: "nonce_fork_task_01",
    body: { type: "task.create", projectId: project.id, prompt: "Explore two designs" },
  });
  assert.equal(taskRes.ok, true);
  if (!taskRes.ok) return;

  const parentRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_fork_parent",
    clientKind: "local",
    deviceId: "dev_1",
    workspaceId: ws.id,
    issuedAt: clock.nowIso(),
    expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
    nonce: "nonce_fork_parent_01",
    body: { type: "run.start", taskId: String(taskRes.data.taskId) },
  });
  assert.equal(parentRes.ok, true);
  if (!parentRes.ok) return;
  const parentRunId = String(parentRes.data.runId);

  storage.insertCheckpoint({
    id: "cp_branch_point",
    workspaceId: ws.id,
    runId: parentRunId,
    commitSha: "abcdef1234567890",
    label: "before refactor",
    createdAt: clock.nowIso(),
  });

  const forkRes = engine.executeCommand({
    v: 1,
    commandId: "cmd_fork_child",
    clientKind: "local",
    deviceId: "dev_1",
    workspaceId: ws.id,
    issuedAt: clock.nowIso(),
    expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
    nonce: "nonce_fork_child_01",
    body: {
      type: "run.fork",
      parentRunId,
      checkpointId: "cp_branch_point",
      executorMode: "cli",
    },
  });
  assert.equal(forkRes.ok, true);
  if (!forkRes.ok) return;
  const child = storage.getRun(String(forkRes.data.runId));
  assert.ok(child);
  assert.equal(child.parentRunId, parentRunId);
  assert.equal(child.forkFromCheckpointId, "cp_branch_point");
  assert.equal(child.baseSha, "abcdef1234567890");
  assert.equal(child.executorMode, "cli");
});
