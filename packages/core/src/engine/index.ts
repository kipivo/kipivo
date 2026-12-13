import {
  CommandEnvelopeSchema,
  type CommandEnvelope,
  type StreamChunk,
  type WorkspaceEvent,
} from "@kipivo/protocol/client";
import type { Project, ProjectKind, Workspace } from "@kipivo/protocol/domain";
import type { RunnerToCoreMessage } from "@kipivo/protocol/runner";
import { PolicyEngine } from "../policy/index.js";
import { SkillRegistry } from "../skills/index.js";
import { ApprovalCoordinator } from "./approval-coordinator.js";
import { HarnessExecutor } from "./harness-executor.js";
import { RunnerEventCoordinator } from "./runner-events.js";
import { StreamDispatcher } from "./stream-dispatcher.js";
import { executeCommandBody } from "./task-commands.js";
import type { CommandResult, CoreEngineDeps, EngineContext, TxSideEffects } from "./types.js";

export type { CommandResult, CoreEngineDeps } from "./types.js";

/**
 * Single authoritative Local Core engine facade.
 * Pure Kernel invariant: depends ONLY on `@kipivo/protocol` and injected ports.
 */
export class KipivoCoreEngine {
  readonly #ctx: EngineContext;
  readonly #dispatcher: StreamDispatcher;
  readonly #approvals: ApprovalCoordinator;
  readonly #harnessExecutor: HarnessExecutor;
  readonly #runnerEvents: RunnerEventCoordinator;
  readonly #unsubscribeRunner: () => void;
  readonly #unsubscribeRunnerDisconnect?: () => void;

  constructor(deps: CoreEngineDeps) {
    this.#ctx = {
      storage: deps.storage,
      ...(deps.botFolders ? { botFolders: deps.botFolders } : {}),
      runner: deps.runner,
      clock: deps.clock,
      ids: deps.ids,
      hash: deps.hash,
      policy: deps.policy ?? new PolicyEngine(),
      skills: deps.skills ?? new SkillRegistry(),
      ...(deps.harness ? { harness: deps.harness } : {}),
      ...(deps.onRunClaimed ? { onRunClaimed: deps.onRunClaimed } : {}),
      approvalTtlMs: deps.approvalTtlMs ?? 15 * 60_000,
      toolTimeoutMs: deps.toolTimeoutMs ?? 120_000,
    };

    this.#dispatcher = new StreamDispatcher(this.#ctx.clock);
    this.#approvals = new ApprovalCoordinator(this.#ctx, this.#dispatcher);
    this.#harnessExecutor = new HarnessExecutor(this.#ctx, this.#approvals, this.#dispatcher);
    this.#runnerEvents = new RunnerEventCoordinator(
      this.#ctx,
      this.#dispatcher,
      this.#harnessExecutor,
    );

    this.#unsubscribeRunner = this.#ctx.runner.onMessage((msg) => {
      this.#runnerEvents.handleRunnerMessage(msg);
    });
    if (this.#ctx.runner.onDisconnect) {
      this.#unsubscribeRunnerDisconnect = this.#ctx.runner.onDisconnect((reason) => {
        this.handleRunnerDisconnect(reason);
      });
    }
  }

  get droppedStreamCount() {
    return this.#runnerEvents.droppedStreams;
  }
  get skills(): SkillRegistry {
    return this.#ctx.skills;
  }

  get policy(): PolicyEngine {
    return this.#ctx.policy;
  }

  dispose(): void {
    this.#unsubscribeRunner();
    this.#unsubscribeRunnerDisconnect?.();
    this.#harnessExecutor.dispose();
    this.#dispatcher.clear();
  }

  onWorkspaceEvent(listener: (event: WorkspaceEvent) => void): () => void {
    return this.#dispatcher.onWorkspaceEvent(listener);
  }

  onStreamChunk(listener: (chunk: StreamChunk) => void): () => void {
    return this.#dispatcher.onStreamChunk(listener);
  }

  getLatestPtySnapshot(
    ptyId: string,
  ): Extract<RunnerToCoreMessage, { type: "pty.snapshot" }> | null {
    return this.#runnerEvents.getLatestPtySnapshot(ptyId);
  }

  previewApproval(workspaceId: string, id: string, digest: string) {
    return this.#approvals.preview(workspaceId, id, digest);
  }

  createWorkspace(name: string): Workspace {
    const now = this.#ctx.clock.nowIso();
    const ws: Workspace = {
      id: this.#ctx.ids.next("ws"),
      name,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    const event = this.#ctx.storage.runInTransaction(() => {
      this.#ctx.storage.workspaces.insert(ws);
      return this.#ctx.storage.events.append({
        eventId: this.#ctx.ids.next("ev"),
        workspaceId: ws.id,
        at: now,
        entityType: "workspace",
        entityId: ws.id,
        kind: "workspace.created",
        version: ws.version,
        payload: { workspace: ws },
      });
    });
    this.#dispatcher.emitWorkspaceEvent(event);
    return ws;
  }

  registerProject(input: {
    workspaceId: string;
    name: string;
    kind: ProjectKind;
    rootPath: string;
    defaultBranch?: string;
  }): Project {
    if (this.#ctx.storage.bots.forWorkspace(input.workspaceId))
      throw new Error("BOT_BIND_REQUIRED");
    const now = this.#ctx.clock.nowIso();
    const project: Project = {
      id: this.#ctx.ids.next("proj"),
      workspaceId: input.workspaceId,
      name: input.name,
      kind: input.kind,
      rootPath: input.rootPath,
      ...(input.defaultBranch ? { defaultBranch: input.defaultBranch } : {}),
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    const event = this.#ctx.storage.runInTransaction(() => {
      this.#ctx.storage.projects.insert(project);
      return this.#ctx.storage.events.append({
        eventId: this.#ctx.ids.next("ev"),
        workspaceId: project.workspaceId,
        at: now,
        entityType: "project",
        entityId: project.id,
        kind: "project.registered",
        version: project.version,
        payload: { project },
      });
    });
    this.#dispatcher.emitWorkspaceEvent(event);
    return project;
  }

  // Compose Bot task creation, run registration and conversation linking in one commit.
  // Synchronous listeners must never observe a partial or rolled-back handoff.
  commitCommands<T>(apply: (execute: (input: CommandEnvelope) => CommandResult) => T): T {
    const publish: (() => void)[] = [];
    const result = this.#ctx.storage.runInTransaction(() =>
      apply((input) => this.#executeCommand(input, publish)),
    );
    for (const notify of publish) notify();
    return result;
  }

  executeCommand(rawEnvelope: CommandEnvelope): CommandResult {
    return this.#executeCommand(rawEnvelope);
  }
  #executeCommand(rawEnvelope: CommandEnvelope, afterCommit?: (() => void)[]): CommandResult {
    const envelope = CommandEnvelopeSchema.parse(rawEnvelope);
    const nowMs = this.#ctx.clock.nowMs();
    const nowIso = this.#ctx.clock.nowIso();

    const digest = this.#ctx.hash.sha256Hex(
      JSON.stringify(
        [
          envelope.workspaceId,
          envelope.deviceId,
          envelope.clientKind,
          envelope.expectedVersion,
          envelope.body,
        ],
        (_key, value: unknown) =>
          value && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(
                Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
              )
            : value,
      ),
    );
    const existingReceipt = this.#ctx.storage.receipts.get(envelope.commandId);
    if (existingReceipt) {
      const { digest: recorded, result: parsed } = JSON.parse(existingReceipt.resultJson) as {
        digest: string;
        result: CommandResult;
      };
      if (digest !== recorded)
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "REPLAY_DETECTED",
          message: "Command ID already bound to a different request",
        };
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

    if (
      this.#ctx.storage.receipts.hasDeviceNonce({
        deviceId: envelope.deviceId,
        nonce: envelope.nonce,
      })
    ) {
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

    const txOut: TxSideEffects = {
      emittedEvent: null,
      extraEmittedEvents: [],
      cancelledRunId: null,
      cancelledReason: null,
      resolvedApprovalSignal: null,
    };

    const result = this.#ctx.storage.runInTransaction<CommandResult>(() => {
      const saveReceipt = (res: CommandResult): CommandResult => {
        if (res.ok) {
          this.#ctx.storage.receipts.insert({
            commandId: envelope.commandId,
            workspaceId: envelope.workspaceId,
            deviceId: envelope.deviceId,
            nonce: envelope.nonce,
            commandType: envelope.body.type,
            resultJson: JSON.stringify({ digest, result: res }),
            createdAt: nowIso,
          });
        }
        return res;
      };

      return executeCommandBody({
        ctx: this.#ctx,
        approvals: this.#approvals,
        envelope,
        nowMs,
        nowIso,
        txOut,
        saveReceipt,
      });
    });

    // Deliver only after commit. Replayed receipts deliberately have no live acknowledgement.
    const publish = (event: WorkspaceEvent) => {
      if (event.kind === "run.steered" && result.ok) {
        const { runId, message, mode } = event.payload as Record<string, unknown>;
        let received = false;
        if (
          typeof runId === "string" &&
          typeof message === "string" &&
          (mode === "queue" || mode === "interrupt")
        ) {
          try {
            received = this.#ctx.harness?.steerRun?.(runId, message, mode) === true;
          } catch {
            /* A missing acknowledgement must never trigger automatic replay. */
          }
        }
        result.data.directiveReceived = received;
      }
      this.#dispatcher.emitWorkspaceEvent(event);
    };
    const deliver = () => {
      if (txOut.emittedEvent) publish(txOut.emittedEvent);
      for (const extra of txOut.extraEmittedEvents) publish(extra);
      if (txOut.resolvedApprovalSignal) {
        this.#approvals.resolvePendingWaiter(txOut.resolvedApprovalSignal);
      }
      if (txOut.cancelledRunId) {
        this.#harnessExecutor.cancelRun(
          txOut.cancelledRunId,
          txOut.cancelledReason ?? "Run cancelled",
        );
      }
    };
    if (afterCommit) afterCommit.push(deliver);
    else deliver();
    return result;
  }

  retireUnconfirmedDispatches() {
    // Pending messages from a previous host epoch must never fire on an unrelated RPC.
    // Recover executions by identity; other side effects require fresh user intent.
    const { storage, clock } = this.#ctx;
    storage.runInTransaction(() => {
      for (const row of storage.outbox.listPending(-1)) {
        if (row.kind === "runner.send")
          storage.outbox.markStatus({ id: row.id, status: "failed", nowIso: clock.nowIso() });
      }
    });
  }

  flushOutbox(): Promise<number> {
    return this.#runnerEvents.flushOutbox();
  }

  requestReconcileForActiveRuns(): Promise<string[]> {
    return this.#runnerEvents.requestReconcileForActiveRuns();
  }

  executeHarnessRun(runId: string): Promise<{
    summary: string;
    resolvedProfileName?: string;
    resolvedProvider?: string;
    resolvedModelId?: string;
  }> {
    return this.#harnessExecutor.executeHarnessRun(runId);
  }

  handleRunnerDisconnect(reason = "Runner disconnected"): number {
    const count = this.#harnessExecutor.handleRunnerDisconnect(reason);
    this.#runnerEvents.interruptChecks();
    if (this.#ctx.onRunClaimed) {
      for (const run of this.#ctx.storage.runs.listByStatuses([
        "dispatching",
        "running",
        "awaiting_approval",
        "cancelling",
      ])) {
        this.#harnessExecutor.interrupt(run.id, reason);
      }
    }
    return count;
  }

  handleRunnerMessage(msg: RunnerToCoreMessage): void {
    this.#runnerEvents.handleRunnerMessage(msg);
  }
}
