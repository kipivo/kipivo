import {
  CommandEnvelopeSchema,
  type CommandEnvelope,
  type StreamChunk,
  type WorkspaceEvent,
} from "@kipivo/protocol/client";
import {
  canTransitionRun,
  type Approval,
  type CommandErrorCode,
  type Project,
  type ProjectKind,
  type PtySession,
  type ReviewComment,
  type Run,
  type Task,
  type Workspace,
} from "@kipivo/protocol/domain";
import type { CoreToRunnerMessage, RunnerToCoreMessage } from "@kipivo/protocol/runner";
import {
  buildRunGrantKey,
  computeApprovalDigest,
  PolicyEngine,
  redactSecrets,
} from "../policy/index.js";
import type {
  ClockPort,
  HarnessAdapterPort,
  HarnessToolRequest,
  HarnessToolResponse,
  HashPort,
  IdGeneratorPort,
  RunnerPort,
  StoragePort,
} from "../ports/index.js";
import { SkillRegistry } from "../skills/index.js";

export type CommandResult =
  | {
      ok: true;
      commandId: string;
      replayed: boolean;
      workspaceSeq: number;
      data: Record<string, unknown>;
    }
  | {
      ok: false;
      commandId: string;
      code: CommandErrorCode;
      message: string;
    };

export interface CoreEngineDeps {
  storage: StoragePort;
  runner: RunnerPort;
  clock: ClockPort;
  ids: IdGeneratorPort;
  hash: HashPort;
  policy?: PolicyEngine;
  skills?: SkillRegistry;
  harness?: HarnessAdapterPort;
  approvalTtlMs?: number;
}

interface PendingApprovalWaiter {
  resolve: (decision: "allow" | "deny") => void;
  actionKind: string;
  arguments: Record<string, unknown>;
  runId: string;
}

interface PendingToolWaiter {
  resolve: (result: HarnessToolResponse) => void;
}

export class KipivoCoreEngine {
  readonly #storage: StoragePort;
  readonly #runner: RunnerPort;
  readonly #clock: ClockPort;
  readonly #ids: IdGeneratorPort;
  readonly #hash: HashPort;
  readonly #policy: PolicyEngine;
  readonly #skills: SkillRegistry;
  readonly #harness?: HarnessAdapterPort;
  readonly #approvalTtlMs: number;
  readonly #eventListeners = new Set<(event: WorkspaceEvent) => void>();
  readonly #streamListeners = new Set<(chunk: StreamChunk) => void>();
  readonly #streamSeq = new Map<string, number>();
  readonly #pendingApprovals = new Map<string, PendingApprovalWaiter>();
  readonly #pendingTools = new Map<string, PendingToolWaiter>();
  readonly #ptySnapshots = new Map<
    string,
    Extract<RunnerToCoreMessage, { type: "pty.snapshot" }>
  >();
  readonly #unsubscribeRunner: () => void;

  constructor(deps: CoreEngineDeps) {
    this.#storage = deps.storage;
    this.#runner = deps.runner;
    this.#clock = deps.clock;
    this.#ids = deps.ids;
    this.#hash = deps.hash;
    this.#policy = deps.policy ?? new PolicyEngine();
    this.#skills = deps.skills ?? new SkillRegistry();
    this.#harness = deps.harness;
    this.#approvalTtlMs = deps.approvalTtlMs ?? 15 * 60_000;
    this.#unsubscribeRunner = this.#runner.onMessage((msg) => {
      this.handleRunnerMessage(msg);
    });
  }

  get skills(): SkillRegistry {
    return this.#skills;
  }

  get policy(): PolicyEngine {
    return this.#policy;
  }

  dispose(): void {
    this.#unsubscribeRunner();
    this.#eventListeners.clear();
    this.#streamListeners.clear();
  }

  onWorkspaceEvent(listener: (event: WorkspaceEvent) => void): () => void {
    this.#eventListeners.add(listener);
    return () => this.#eventListeners.delete(listener);
  }

  onStreamChunk(listener: (chunk: StreamChunk) => void): () => void {
    this.#streamListeners.add(listener);
    return () => this.#streamListeners.delete(listener);
  }

  getLatestPtySnapshot(
    ptyId: string,
  ): Extract<RunnerToCoreMessage, { type: "pty.snapshot" }> | null {
    return this.#ptySnapshots.get(ptyId) ?? null;
  }

  createWorkspace(name: string): Workspace {
    const now = this.#clock.nowIso();
    const ws: Workspace = {
      id: this.#ids.next("ws"),
      name,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    const event = this.#storage.runInTransaction(() => {
      this.#storage.insertWorkspace(ws);
      return this.#storage.appendWorkspaceEvent({
        eventId: this.#ids.next("ev"),
        workspaceId: ws.id,
        at: now,
        entityType: "workspace",
        entityId: ws.id,
        kind: "workspace.created",
        version: ws.version,
        payload: { workspace: ws },
      });
    });
    this.#emitWorkspaceEvent(event);
    return ws;
  }

  registerProject(input: {
    workspaceId: string;
    name: string;
    kind: ProjectKind;
    rootPath: string;
    defaultBranch?: string;
  }): Project {
    const now = this.#clock.nowIso();
    const project: Project = {
      id: this.#ids.next("proj"),
      workspaceId: input.workspaceId,
      name: input.name,
      kind: input.kind,
      rootPath: input.rootPath,
      ...(input.defaultBranch ? { defaultBranch: input.defaultBranch } : {}),
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    const event = this.#storage.runInTransaction(() => {
      this.#storage.insertProject(project);
      return this.#storage.appendWorkspaceEvent({
        eventId: this.#ids.next("ev"),
        workspaceId: project.workspaceId,
        at: now,
        entityType: "project",
        entityId: project.id,
        kind: "project.registered",
        version: project.version,
        payload: { project },
      });
    });
    this.#emitWorkspaceEvent(event);
    return project;
  }

  executeCommand(rawEnvelope: CommandEnvelope): CommandResult {
    const envelope = CommandEnvelopeSchema.parse(rawEnvelope);
    const nowMs = this.#clock.nowMs();
    const nowIso = this.#clock.nowIso();

    const existingReceipt = this.#storage.getCommandReceipt(envelope.commandId);
    if (existingReceipt) {
      const parsed = JSON.parse(existingReceipt.resultJson) as CommandResult;
      return parsed.ok ? { ...parsed, replayed: true } : parsed;
    }

    if (Date.parse(envelope.expiresAt) < nowMs) {
      return {
        ok: false,
        commandId: envelope.commandId,
        code: "COMMAND_EXPIRED",
        message: "Command has expired before acceptance",
      };
    }

    if (this.#storage.hasDeviceNonce(envelope.deviceId, envelope.nonce)) {
      return {
        ok: false,
        commandId: envelope.commandId,
        code: "REPLAY_DETECTED",
        message: "Duplicate nonce for device",
      };
    }

    if (
      envelope.clientKind === "remote" &&
      (envelope.body.type === "pty.write" || envelope.body.type === "pty.signal")
    ) {
      return {
        ok: false,
        commandId: envelope.commandId,
        code: "UNAUTHORIZED_SCOPE",
        message: "Remote clients require explicit pty:write grant for interactive PTY input",
      };
    }

    const txOut: {
      emittedEvent: WorkspaceEvent | null;
      extraEmittedEvents: WorkspaceEvent[];
      resolvedApprovalSignal: {
        approvalId: string;
        decision: "allow" | "deny";
        scopeGrant?: "once" | "run";
      } | null;
    } = {
      emittedEvent: null,
      extraEmittedEvents: [],
      resolvedApprovalSignal: null,
    };

    const result = this.#storage.runInTransaction<CommandResult>(() => {
      const saveReceipt = (res: CommandResult): CommandResult => {
        if (res.ok) {
          this.#storage.insertCommandReceipt({
            commandId: envelope.commandId,
            workspaceId: envelope.workspaceId,
            deviceId: envelope.deviceId,
            nonce: envelope.nonce,
            commandType: envelope.body.type,
            resultJson: JSON.stringify(res),
            createdAt: nowIso,
          });
        }
        return res;
      };

      const body = envelope.body;

      switch (body.type) {
        case "task.create": {
          const project = this.#storage.getProject(body.projectId);
          if (!project || project.workspaceId !== envelope.workspaceId) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: `Project ${body.projectId} not found in workspace ${envelope.workspaceId}`,
            };
          }
          const task: Task = {
            id: this.#ids.next("task"),
            workspaceId: envelope.workspaceId,
            projectId: body.projectId,
            prompt: redactSecrets(body.prompt),
            createdAt: nowIso,
            updatedAt: nowIso,
            version: 1,
          };
          this.#storage.insertTask(task);
          txOut.emittedEvent = this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: envelope.workspaceId,
            at: nowIso,
            entityType: "task",
            entityId: task.id,
            kind: "task.created",
            version: task.version,
            payload: { task },
          });
          return saveReceipt({
            ok: true,
            commandId: envelope.commandId,
            replayed: false,
            workspaceSeq: txOut.emittedEvent.workspaceSeq,
            data: { taskId: task.id },
          });
        }

        case "run.start": {
          const task = this.#storage.getTask(body.taskId);
          if (!task || task.workspaceId !== envelope.workspaceId) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: `Task ${body.taskId} not found in workspace`,
            };
          }
          const project = this.#storage.getProject(task.projectId);
          if (!project) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: `Project ${task.projectId} not found`,
            };
          }
          const runId = this.#ids.next("run");
          const executionId = this.#ids.next("exec");
          const executorMode = body.executorMode ?? "api";
          const run: Run = {
            id: runId,
            workspaceId: envelope.workspaceId,
            taskId: task.id,
            projectId: project.id,
            executionId,
            status: "dispatching",
            executorMode,
            parentRunId: null,
            forkFromCheckpointId: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            version: 1,
          };
          this.#storage.insertRun(run);
          txOut.emittedEvent = this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: envelope.workspaceId,
            at: nowIso,
            entityType: "run",
            entityId: run.id,
            kind: "run.dispatched",
            version: run.version,
            payload: { run },
          });
          const runnerMsg: CoreToRunnerMessage = {
            type: "execution.start",
            executionId,
            workspaceId: envelope.workspaceId,
            runId,
            projectKind: project.kind,
            rootPath: project.rootPath,
            executorMode,
          };
          this.#storage.enqueueOutbox(
            `exec.start:${executionId}`,
            "runner.send",
            runnerMsg,
            nowIso,
          );
          return saveReceipt({
            ok: true,
            commandId: envelope.commandId,
            replayed: false,
            workspaceSeq: txOut.emittedEvent.workspaceSeq,
            data: { runId, executionId },
          });
        }

        case "run.fork": {
          const parentRun = this.#storage.getRun(body.parentRunId);
          const checkpoint = this.#storage.getCheckpoint(body.checkpointId);
          if (
            !parentRun ||
            parentRun.workspaceId !== envelope.workspaceId ||
            !checkpoint ||
            checkpoint.runId !== parentRun.id
          ) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: "Parent run or checkpoint not found in workspace",
            };
          }
          const project = this.#storage.getProject(parentRun.projectId);
          if (!project) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: `Project ${parentRun.projectId} not found`,
            };
          }
          const runId = this.#ids.next("run");
          const executionId = this.#ids.next("exec");
          const executorMode = body.executorMode ?? parentRun.executorMode;
          const childRun: Run = {
            id: runId,
            workspaceId: envelope.workspaceId,
            taskId: parentRun.taskId,
            projectId: project.id,
            executionId,
            status: "dispatching",
            executorMode,
            parentRunId: parentRun.id,
            forkFromCheckpointId: checkpoint.id,
            baseSha: checkpoint.commitSha,
            createdAt: nowIso,
            updatedAt: nowIso,
            version: 1,
          };
          this.#storage.insertRun(childRun);
          txOut.emittedEvent = this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: envelope.workspaceId,
            at: nowIso,
            entityType: "run",
            entityId: childRun.id,
            kind: "run.forked",
            version: childRun.version,
            payload: { run: childRun, parentRunId: parentRun.id, checkpointId: checkpoint.id },
          });
          const runnerMsg: CoreToRunnerMessage = {
            type: "execution.start",
            executionId,
            workspaceId: envelope.workspaceId,
            runId,
            projectKind: project.kind,
            rootPath: project.rootPath,
            baseSha: checkpoint.commitSha,
            executorMode,
          };
          this.#storage.enqueueOutbox(
            `exec.start:${executionId}`,
            "runner.send",
            runnerMsg,
            nowIso,
          );
          return saveReceipt({
            ok: true,
            commandId: envelope.commandId,
            replayed: false,
            workspaceSeq: txOut.emittedEvent.workspaceSeq,
            data: {
              runId,
              executionId,
              parentRunId: parentRun.id,
              forkFromCheckpointId: checkpoint.id,
              baseSha: checkpoint.commitSha,
            },
          });
        }

        case "run.cancel": {
          const run = this.#storage.getRun(body.runId);
          if (!run || run.workspaceId !== envelope.workspaceId) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: `Run ${body.runId} not found`,
            };
          }
          if (envelope.expectedVersion !== undefined && run.version !== envelope.expectedVersion) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "STALE_VERSION",
              message: `Expected run version ${envelope.expectedVersion}, actual ${run.version}`,
            };
          }
          if (!canTransitionRun(run.status, "cancelling")) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "ALREADY_DECIDED",
              message: `Run ${run.id} cannot transition from ${run.status} to cancelling`,
            };
          }
          const updated = this.#storage.updateRunState(run.id, run.version, {
            status: "cancelling",
            updatedAt: nowIso,
          });
          if (!updated) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "STALE_VERSION",
              message: "Concurrent run update detected",
            };
          }
          txOut.emittedEvent = this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: envelope.workspaceId,
            at: nowIso,
            entityType: "run",
            entityId: updated.id,
            kind: "run.cancelling",
            version: updated.version,
            payload: { runId: updated.id, reason: body.reason },
          });
          const cancelMsg: CoreToRunnerMessage = {
            type: "execution.cancel",
            executionId: updated.executionId,
            ...(body.reason ? { reason: body.reason } : {}),
          };
          this.#storage.enqueueOutbox(
            `exec.cancel:${updated.executionId}:${updated.version}`,
            "runner.send",
            cancelMsg,
            nowIso,
          );
          return saveReceipt({
            ok: true,
            commandId: envelope.commandId,
            replayed: false,
            workspaceSeq: txOut.emittedEvent.workspaceSeq,
            data: { runId: updated.id, status: updated.status },
          });
        }

        case "run.steer": {
          const run = this.#storage.getRun(body.runId);
          if (!run || run.workspaceId !== envelope.workspaceId) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: `Run ${body.runId} not found`,
            };
          }
          txOut.emittedEvent = this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: envelope.workspaceId,
            at: nowIso,
            entityType: "run",
            entityId: run.id,
            kind: "run.steered",
            version: run.version,
            payload: {
              runId: run.id,
              mode: body.mode,
              message: redactSecrets(body.message),
            },
          });
          return saveReceipt({
            ok: true,
            commandId: envelope.commandId,
            replayed: false,
            workspaceSeq: txOut.emittedEvent.workspaceSeq,
            data: { runId: run.id, mode: body.mode },
          });
        }

        case "approval.respond": {
          const approval = this.#storage.getApproval(body.approvalId);
          if (!approval || approval.workspaceId !== envelope.workspaceId) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: `Approval ${body.approvalId} not found`,
            };
          }
          if (approval.status !== "pending") {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "ALREADY_DECIDED",
              message: `Approval ${approval.id} already resolved as ${approval.status}`,
            };
          }
          if (Date.parse(approval.expiresAt) < nowMs) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "COMMAND_EXPIRED",
              message: `Approval ${approval.id} has expired`,
            };
          }
          if (approval.digest !== body.digest) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "DIGEST_MISMATCH",
              message: "Approval digest does not match pending action content",
            };
          }
          if (
            envelope.expectedVersion !== undefined &&
            approval.version !== envelope.expectedVersion
          ) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "STALE_VERSION",
              message: `Expected approval version ${envelope.expectedVersion}, actual ${approval.version}`,
            };
          }

          const nextStatus = body.decision === "allow" ? "allowed" : "denied";
          const resolved = this.#storage.resolveApproval(
            approval.id,
            approval.version,
            nextStatus,
            nowIso,
          );
          if (!resolved) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "ALREADY_DECIDED",
              message: "Concurrent approval resolution detected",
            };
          }

          const run = this.#storage.getRun(approval.runId);
          if (run && run.status === "awaiting_approval") {
            this.#storage.updateRunState(run.id, run.version, {
              status: "running",
              updatedAt: nowIso,
            });
          }

          txOut.emittedEvent = this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: envelope.workspaceId,
            at: nowIso,
            entityType: "approval",
            entityId: resolved.id,
            kind: `approval.${nextStatus}`,
            version: resolved.version,
            payload: {
              approvalId: resolved.id,
              runId: resolved.runId,
              decision: body.decision,
              digest: resolved.digest,
            },
          });

          const runnerMsg: CoreToRunnerMessage = {
            type: "approval.resolved",
            executionId: resolved.executionId,
            approvalId: resolved.id,
            decision: body.decision,
            digest: resolved.digest,
          };
          this.#storage.enqueueOutbox(
            `approval.resolved:${resolved.id}`,
            "runner.send",
            runnerMsg,
            nowIso,
          );

          txOut.resolvedApprovalSignal = {
            approvalId: resolved.id,
            decision: body.decision,
            ...(body.scopeGrant ? { scopeGrant: body.scopeGrant } : {}),
          };

          return saveReceipt({
            ok: true,
            commandId: envelope.commandId,
            replayed: false,
            workspaceSeq: txOut.emittedEvent.workspaceSeq,
            data: { approvalId: resolved.id, status: resolved.status },
          });
        }

        case "merge.execute": {
          const run = this.#storage.getRun(body.runId);
          if (!run || run.workspaceId !== envelope.workspaceId) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: `Run ${body.runId} not found`,
            };
          }
          txOut.emittedEvent = this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: envelope.workspaceId,
            at: nowIso,
            entityType: "run",
            entityId: run.id,
            kind: "merge.requested",
            version: run.version,
            payload: { runId: run.id, strategy: body.strategy },
          });
          const mergeMsg: CoreToRunnerMessage = {
            type: "merge.execute",
            executionId: run.executionId,
            strategy: body.strategy,
            expectedHeadSha: body.expectedHeadSha,
          };
          this.#storage.enqueueOutbox(
            `merge:${run.executionId}:${body.expectedHeadSha}`,
            "runner.send",
            mergeMsg,
            nowIso,
          );
          return saveReceipt({
            ok: true,
            commandId: envelope.commandId,
            replayed: false,
            workspaceSeq: txOut.emittedEvent.workspaceSeq,
            data: { runId: run.id, strategy: body.strategy },
          });
        }

        case "checkpoint.restore": {
          const run = this.#storage.getRun(body.runId);
          const checkpoint = this.#storage.getCheckpoint(body.checkpointId);
          if (!run || !checkpoint || checkpoint.runId !== run.id) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: "Checkpoint or run not found",
            };
          }
          txOut.emittedEvent = this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: envelope.workspaceId,
            at: nowIso,
            entityType: "checkpoint",
            entityId: checkpoint.id,
            kind: "checkpoint.restore.requested",
            version: 1,
            payload: { runId: run.id, checkpointId: checkpoint.id },
          });
          const restoreMsg: CoreToRunnerMessage = {
            type: "checkpoint.restore",
            executionId: run.executionId,
            checkpointId: checkpoint.id,
            commitSha: checkpoint.commitSha,
          };
          this.#storage.enqueueOutbox(
            `checkpoint.restore:${checkpoint.id}:${envelope.commandId}`,
            "runner.send",
            restoreMsg,
            nowIso,
          );
          return saveReceipt({
            ok: true,
            commandId: envelope.commandId,
            replayed: false,
            workspaceSeq: txOut.emittedEvent.workspaceSeq,
            data: { checkpointId: checkpoint.id },
          });
        }

        case "pty.open": {
          const project = this.#storage.getProject(body.projectId);
          if (!project || project.workspaceId !== envelope.workspaceId) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: `Project ${body.projectId} not found`,
            };
          }
          const run = body.runId ? this.#storage.getRun(body.runId) : null;
          const ptyId = this.#ids.next("pty");
          const cwd = run?.worktreePath ?? project.rootPath;
          const pty: PtySession = {
            id: ptyId,
            workspaceId: envelope.workspaceId,
            ...(run ? { runId: run.id } : {}),
            owner: body.owner,
            cols: body.cols,
            rows: body.rows,
            cwd,
            active: true,
            createdAt: nowIso,
          };
          this.#storage.insertPtySession(pty);
          txOut.emittedEvent = this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: envelope.workspaceId,
            at: nowIso,
            entityType: "pty",
            entityId: pty.id,
            kind: "pty.opened",
            version: 1,
            payload: { pty },
          });
          const openMsg: CoreToRunnerMessage = {
            type: "pty.open",
            ptyId,
            ...(run ? { executionId: run.executionId } : {}),
            owner: body.owner,
            cwd,
            cols: body.cols,
            rows: body.rows,
            ...(body.command ? { command: body.command } : {}),
          };
          this.#storage.enqueueOutbox(`pty.open:${ptyId}`, "runner.send", openMsg, nowIso);
          return saveReceipt({
            ok: true,
            commandId: envelope.commandId,
            replayed: false,
            workspaceSeq: txOut.emittedEvent.workspaceSeq,
            data: { ptyId },
          });
        }

        case "pty.write":
        case "pty.resize":
        case "pty.signal":
        case "pty.snapshot":
        case "pty.close": {
          const pty = this.#storage.getPtySession(body.ptyId);
          if (!pty || pty.workspaceId !== envelope.workspaceId) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: `PTY session ${body.ptyId} not found`,
            };
          }
          let runnerMsg: CoreToRunnerMessage;
          if (body.type === "pty.write") {
            runnerMsg = { type: "pty.write", ptyId: body.ptyId, dataBase64: body.dataBase64 };
          } else if (body.type === "pty.resize") {
            this.#storage.updatePtySession(body.ptyId, { cols: body.cols, rows: body.rows });
            runnerMsg = {
              type: "pty.resize",
              ptyId: body.ptyId,
              cols: body.cols,
              rows: body.rows,
            };
          } else if (body.type === "pty.signal") {
            runnerMsg = { type: "pty.signal", ptyId: body.ptyId, signal: body.signal };
          } else if (body.type === "pty.snapshot") {
            runnerMsg = { type: "pty.snapshot.request", ptyId: body.ptyId };
          } else {
            this.#storage.updatePtySession(body.ptyId, { active: false });
            runnerMsg = { type: "pty.close", ptyId: body.ptyId };
          }
          txOut.emittedEvent = this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: envelope.workspaceId,
            at: nowIso,
            entityType: "pty",
            entityId: body.ptyId,
            kind: body.type,
            version: 1,
            payload: { ptyId: body.ptyId },
          });
          this.#storage.enqueueOutbox(
            `pty:${body.type}:${envelope.commandId}`,
            "runner.send",
            runnerMsg,
            nowIso,
          );
          return saveReceipt({
            ok: true,
            commandId: envelope.commandId,
            replayed: false,
            workspaceSeq: txOut.emittedEvent.workspaceSeq,
            data: { ptyId: body.ptyId },
          });
        }

        case "review.comment.add": {
          const run = this.#storage.getRun(body.runId);
          if (!run || run.workspaceId !== envelope.workspaceId) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: `Run ${body.runId} not found`,
            };
          }
          const lineStart = Math.min(body.lineStart, body.lineEnd);
          const lineEnd = Math.max(body.lineStart, body.lineEnd);
          const safeBody = redactSecrets(body.body);
          const comment: ReviewComment = {
            id: this.#ids.next("rev"),
            workspaceId: envelope.workspaceId,
            runId: run.id,
            file: body.file,
            lineStart,
            lineEnd,
            hunkHash: body.hunkHash,
            body: safeBody,
            status: "open",
            authorDeviceId: envelope.deviceId,
            createdAt: nowIso,
            version: 1,
          };
          this.#storage.insertReviewComment(comment);
          txOut.emittedEvent = this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: envelope.workspaceId,
            at: nowIso,
            entityType: "review_comment",
            entityId: comment.id,
            kind: "review.comment.added",
            version: comment.version,
            payload: { comment },
          });

          let steered = false;
          let lastSeq = txOut.emittedEvent.workspaceSeq;
          if (body.steerRun) {
            const steerMode = body.steerMode ?? "queue";
            const lineLabel = lineStart === lineEnd ? `L${lineStart}` : `L${lineStart}-L${lineEnd}`;
            const steerMessage = `[Review ${comment.file}:${lineLabel} #${comment.hunkHash}] ${safeBody}`;
            const steerEvent = this.#storage.appendWorkspaceEvent({
              eventId: this.#ids.next("ev"),
              workspaceId: envelope.workspaceId,
              at: nowIso,
              entityType: "run",
              entityId: run.id,
              kind: "run.steered",
              version: run.version,
              payload: {
                runId: run.id,
                mode: steerMode,
                message: steerMessage,
                reviewCommentId: comment.id,
              },
            });
            txOut.extraEmittedEvents.push(steerEvent);
            lastSeq = steerEvent.workspaceSeq;
            steered = true;
          }

          return saveReceipt({
            ok: true,
            commandId: envelope.commandId,
            replayed: false,
            workspaceSeq: lastSeq,
            data: { commentId: comment.id, runId: run.id, steered },
          });
        }

        case "review.comment.resolve": {
          const existing = this.#storage.getReviewComment(body.commentId);
          if (!existing || existing.workspaceId !== envelope.workspaceId) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "UNAUTHORIZED_SCOPE",
              message: `Review comment ${body.commentId} not found`,
            };
          }
          if (existing.status === "resolved") {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "ALREADY_DECIDED",
              message: `Review comment ${existing.id} is already resolved`,
            };
          }
          if (
            envelope.expectedVersion !== undefined &&
            existing.version !== envelope.expectedVersion
          ) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "STALE_VERSION",
              message: `Expected review comment version ${envelope.expectedVersion}, actual ${existing.version}`,
            };
          }
          const resolved = this.#storage.resolveReviewComment(
            existing.id,
            existing.version,
            nowIso,
          );
          if (!resolved) {
            return {
              ok: false,
              commandId: envelope.commandId,
              code: "ALREADY_DECIDED",
              message: "Concurrent review comment resolution detected",
            };
          }
          txOut.emittedEvent = this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: envelope.workspaceId,
            at: nowIso,
            entityType: "review_comment",
            entityId: resolved.id,
            kind: "review.comment.resolved",
            version: resolved.version,
            payload: { commentId: resolved.id, runId: resolved.runId, status: resolved.status },
          });
          return saveReceipt({
            ok: true,
            commandId: envelope.commandId,
            replayed: false,
            workspaceSeq: txOut.emittedEvent.workspaceSeq,
            data: { commentId: resolved.id, status: resolved.status },
          });
        }
      }
    });

    if (txOut.emittedEvent) {
      this.#emitWorkspaceEvent(txOut.emittedEvent);
    }
    for (const extra of txOut.extraEmittedEvents) {
      this.#emitWorkspaceEvent(extra);
    }

    if (txOut.resolvedApprovalSignal) {
      const signal = txOut.resolvedApprovalSignal;
      const waiter = this.#pendingApprovals.get(signal.approvalId);
      if (waiter) {
        this.#pendingApprovals.delete(signal.approvalId);
        if (signal.decision === "allow" && signal.scopeGrant === "run") {
          this.#policy.grantForRun(
            waiter.runId,
            buildRunGrantKey({ actionKind: waiter.actionKind, arguments: waiter.arguments }),
          );
        }
        waiter.resolve(signal.decision);
      }
    }

    return result;
  }

  async flushOutbox(): Promise<number> {
    const pending = this.#storage.listPendingOutbox();
    let dispatched = 0;
    for (const item of pending) {
      if (item.kind === "runner.send") {
        const msg = JSON.parse(item.payloadJson) as CoreToRunnerMessage;
        await this.#runner.send(msg);
        this.#storage.markOutboxStatus(item.id, "dispatched", this.#clock.nowIso());
        dispatched += 1;
      }
    }
    return dispatched;
  }

  async requestReconcileForActiveRuns(): Promise<string[]> {
    const active = this.#storage.listRunsByStatuses([
      "dispatching",
      "running",
      "awaiting_approval",
      "cancelling",
    ]);
    const executionIds = active.map((run) => run.executionId);
    if (executionIds.length > 0) {
      await this.#runner.send({ type: "execution.reconcile", executionIds });
    }
    return executionIds;
  }

  async executeHarnessRun(runId: string): Promise<{ summary: string }> {
    if (!this.#harness) {
      throw new Error("No HarnessAdapterPort configured on KipivoCoreEngine");
    }
    const run = this.#storage.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    const task = this.#storage.getTask(run.taskId);
    if (!task) throw new Error(`Task not found: ${run.taskId}`);
    const project = this.#storage.getProject(run.projectId);
    if (!project) throw new Error(`Project not found: ${run.projectId}`);

    const result = await this.#harness.runSession({
      run,
      task,
      project,
      skills: this.#skills.listAll(),
      executeTool: async (request) => this.#executeBridgedTool(run, request),
      emitStreamChunk: (kind, payload) => {
        this.#emitStream(`run:${run.id}`, kind, payload);
      },
    });

    this.#policy.clearRunGrants(run.id);
    return { summary: redactSecrets(result.summary) };
  }

  async #executeBridgedTool(run: Run, request: HarnessToolRequest): Promise<HarnessToolResponse> {
    const decision = this.#policy.evaluate({
      runId: run.id,
      actionKind: request.toolName,
      ...(request.targetPath ? { targetPath: request.targetPath } : {}),
      arguments: request.arguments,
    });

    if (decision.effect === "deny") {
      return {
        ok: false,
        outputJson: JSON.stringify({ error: decision.reason }),
      };
    }

    if (decision.effect === "require_approval") {
      const approvalDecision = await this.#awaitApprovalForTool(run, request, decision.reason);
      if (approvalDecision === "deny") {
        return {
          ok: false,
          outputJson: JSON.stringify({ error: "Action denied by human approval" }),
        };
      }
    }

    const callId = this.#ids.next("call");
    const responsePromise = new Promise<HarnessToolResponse>((resolve) => {
      this.#pendingTools.set(callId, { resolve });
    });

    await this.#runner.send({
      type: "tool.exec",
      executionId: run.executionId,
      callId,
      toolName: request.toolName,
      argumentsJson: JSON.stringify(request.arguments),
    });

    return responsePromise;
  }

  async #awaitApprovalForTool(
    run: Run,
    request: HarnessToolRequest,
    reason: string,
  ): Promise<"allow" | "deny"> {
    const nowIso = this.#clock.nowIso();
    const expiresAt = new Date(this.#clock.nowMs() + this.#approvalTtlMs).toISOString();
    const digest = computeApprovalDigest(this.#hash, request.toolName, {
      targetPath: request.targetPath ?? null,
      arguments: request.arguments,
    });

    const approval: Approval = {
      id: this.#ids.next("apr"),
      workspaceId: run.workspaceId,
      runId: run.id,
      executionId: run.executionId,
      actionKind: request.toolName,
      summary: redactSecrets(`${reason} (${request.toolName})`),
      digest,
      status: "pending",
      expiresAt,
      createdAt: nowIso,
      version: 1,
    };

    const event = this.#storage.runInTransaction(() => {
      const latestRun = this.#storage.getRun(run.id);
      if (latestRun && canTransitionRun(latestRun.status, "awaiting_approval")) {
        this.#storage.updateRunState(latestRun.id, latestRun.version, {
          status: "awaiting_approval",
          updatedAt: nowIso,
        });
      }
      this.#storage.insertApproval(approval);
      return this.#storage.appendWorkspaceEvent({
        eventId: this.#ids.next("ev"),
        workspaceId: run.workspaceId,
        at: nowIso,
        entityType: "approval",
        entityId: approval.id,
        kind: "approval.requested",
        version: approval.version,
        payload: { approval },
      });
    });

    const decisionPromise = new Promise<"allow" | "deny">((resolve) => {
      this.#pendingApprovals.set(approval.id, {
        resolve,
        actionKind: request.toolName,
        arguments: request.arguments,
        runId: run.id,
      });
    });

    this.#emitWorkspaceEvent(event);

    return decisionPromise;
  }

  handleRunnerMessage(msg: RunnerToCoreMessage): void {
    const nowIso = this.#clock.nowIso();

    switch (msg.type) {
      case "runner.hello":
        return;

      case "execution.accepted": {
        const event = this.#storage.runInTransaction(() => {
          const run = this.#storage.getRunByExecutionId(msg.executionId);
          if (!run || !canTransitionRun(run.status, "running")) return null;
          const updated = this.#storage.updateRunState(run.id, run.version, {
            status: "running",
            worktreePath: msg.worktreePath,
            updatedAt: nowIso,
          });
          if (!updated) return null;
          return this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: updated.workspaceId,
            at: nowIso,
            entityType: "run",
            entityId: updated.id,
            kind: "run.running",
            version: updated.version,
            payload: { runId: updated.id, worktreePath: msg.worktreePath },
          });
        });
        if (event) this.#emitWorkspaceEvent(event);
        return;
      }

      case "execution.event": {
        const run = this.#storage.getRunByExecutionId(msg.executionId);
        if (!run) return;
        this.#emitStream(`run:${run.id}`, "check.log", {
          spoolSeq: msg.spoolSeq,
          kind: msg.kind,
          payload: redactSecrets(msg.payloadJson),
        });
        return;
      }

      case "tool.result": {
        const waiter = this.#pendingTools.get(msg.callId);
        if (waiter) {
          this.#pendingTools.delete(msg.callId);
          waiter.resolve({
            ok: msg.ok,
            outputJson: redactSecrets(msg.outputJson),
          });
        }
        return;
      }

      case "approval.requested": {
        const event = this.#storage.runInTransaction(() => {
          const run = this.#storage.getRunByExecutionId(msg.executionId);
          if (!run) return null;
          if (canTransitionRun(run.status, "awaiting_approval")) {
            this.#storage.updateRunState(run.id, run.version, {
              status: "awaiting_approval",
              updatedAt: nowIso,
            });
          }
          const approval: Approval = {
            id: msg.approvalId,
            workspaceId: run.workspaceId,
            runId: run.id,
            executionId: msg.executionId,
            actionKind: msg.actionKind,
            summary: redactSecrets(msg.summary),
            digest: msg.digest,
            status: "pending",
            expiresAt: new Date(this.#clock.nowMs() + this.#approvalTtlMs).toISOString(),
            createdAt: nowIso,
            version: 1,
          };
          this.#storage.insertApproval(approval);
          return this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: run.workspaceId,
            at: nowIso,
            entityType: "approval",
            entityId: approval.id,
            kind: "approval.requested",
            version: approval.version,
            payload: { approval },
          });
        });
        if (event) this.#emitWorkspaceEvent(event);
        return;
      }

      case "execution.completed": {
        const event = this.#storage.runInTransaction(() => {
          const run = this.#storage.getRunByExecutionId(msg.executionId);
          if (!run) return null;
          if (!canTransitionRun(run.status, msg.outcome)) return null;
          const updated = this.#storage.updateRunState(run.id, run.version, {
            status: msg.outcome,
            ...(msg.headSha ? { baseSha: msg.headSha } : {}),
            updatedAt: nowIso,
          });
          if (!updated) return null;
          return this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: updated.workspaceId,
            at: nowIso,
            entityType: "run",
            entityId: updated.id,
            kind: `run.${msg.outcome}`,
            version: updated.version,
            payload: {
              runId: updated.id,
              outcome: msg.outcome,
              headSha: msg.headSha,
              errorMessage: msg.errorMessage ? redactSecrets(msg.errorMessage) : undefined,
            },
          });
        });
        if (event) this.#emitWorkspaceEvent(event);
        return;
      }

      case "execution.reconcile.result": {
        const events = this.#storage.runInTransaction(() => {
          const created: WorkspaceEvent[] = [];
          for (const entry of msg.entries) {
            const run = this.#storage.getRunByExecutionId(entry.executionId);
            if (!run) continue;
            if (entry.state === "unknown" && canTransitionRun(run.status, "unknown")) {
              const updated = this.#storage.updateRunState(run.id, run.version, {
                status: "unknown",
                updatedAt: nowIso,
              });
              if (updated) {
                created.push(
                  this.#storage.appendWorkspaceEvent({
                    eventId: this.#ids.next("ev"),
                    workspaceId: updated.workspaceId,
                    at: nowIso,
                    entityType: "run",
                    entityId: updated.id,
                    kind: "run.unknown",
                    version: updated.version,
                    payload: {
                      runId: updated.id,
                      reason: "Unclaimed by runner during reconciliation",
                    },
                  }),
                );
              }
            }
          }
          return created;
        });
        for (const ev of events) {
          this.#emitWorkspaceEvent(ev);
        }
        return;
      }

      case "pty.snapshot": {
        this.#ptySnapshots.set(msg.ptyId, msg);
        this.#emitStream(`pty:${msg.ptyId}`, "pty.snapshot", msg);
        return;
      }

      case "pty.data": {
        this.#emitStream(`pty:${msg.ptyId}`, "pty.data", msg);
        return;
      }

      case "pty.exited": {
        const pty = this.#storage.getPtySession(msg.ptyId);
        if (!pty) return;
        const event = this.#storage.runInTransaction(() => {
          this.#storage.updatePtySession(msg.ptyId, { active: false });
          return this.#storage.appendWorkspaceEvent({
            eventId: this.#ids.next("ev"),
            workspaceId: pty.workspaceId,
            at: nowIso,
            entityType: "pty",
            entityId: pty.id,
            kind: "pty.exited",
            version: 1,
            payload: { ptyId: pty.id, exitCode: msg.exitCode, signal: msg.signal },
          });
        });
        this.#emitWorkspaceEvent(event);
      }
    }
  }

  #emitWorkspaceEvent(event: WorkspaceEvent): void {
    for (const listener of this.#eventListeners) {
      listener(event);
    }
  }

  #emitStream(streamId: string, kind: StreamChunk["kind"], payload: unknown): void {
    const seq = (this.#streamSeq.get(streamId) ?? 0) + 1;
    this.#streamSeq.set(streamId, seq);
    const chunk: StreamChunk = {
      streamId,
      streamSeq: seq,
      at: this.#clock.nowIso(),
      kind,
      payload,
    };
    for (const listener of this.#streamListeners) {
      listener(chunk);
    }
  }
}
