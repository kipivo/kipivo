import type { WorkspaceEvent } from "@kipivo/protocol/client";
import { canTransitionRun, type Approval } from "@kipivo/protocol/domain";
import type { CoreToRunnerMessage, RunnerToCoreMessage } from "@kipivo/protocol/runner";
import { redactSecrets } from "../policy/index.js";
import type { HarnessExecutor } from "./harness-executor.js";
import type { StreamDispatcher } from "./stream-dispatcher.js";
import type { EngineContext } from "./types.js";

/**
 * Handles inbound Runner messages, outbox dispatching, active-run reconciliation,
 * and latest PTY snapshots.
 */
export class RunnerEventCoordinator {
  readonly #ctx: EngineContext;
  readonly #dispatcher: StreamDispatcher;
  readonly #harnessExecutor: HarnessExecutor;
  readonly #ptySnapshots = new Map<
    string,
    Extract<RunnerToCoreMessage, { type: "pty.snapshot" }>
  >();

  constructor(ctx: EngineContext, dispatcher: StreamDispatcher, harnessExecutor: HarnessExecutor) {
    this.#ctx = ctx;
    this.#dispatcher = dispatcher;
    this.#harnessExecutor = harnessExecutor;
  }

  getLatestPtySnapshot(
    ptyId: string,
  ): Extract<RunnerToCoreMessage, { type: "pty.snapshot" }> | null {
    return this.#ptySnapshots.get(ptyId) ?? null;
  }

  async flushOutbox(): Promise<number> {
    const pending = this.#ctx.storage.listPendingOutbox();
    let dispatched = 0;
    for (const item of pending) {
      if (item.kind === "runner.send") {
        const msg = JSON.parse(item.payloadJson) as CoreToRunnerMessage;
        await this.#ctx.runner.send(msg);
        this.#ctx.storage.markOutboxStatus(item.id, "dispatched", this.#ctx.clock.nowIso());
        dispatched += 1;
      }
    }
    return dispatched;
  }

  async requestReconcileForActiveRuns(): Promise<string[]> {
    const active = this.#ctx.storage.listRunsByStatuses([
      "dispatching",
      "running",
      "awaiting_approval",
      "cancelling",
    ]);
    const executionIds = active.map((run) => run.executionId);
    if (executionIds.length > 0) {
      await this.#ctx.runner.send({ type: "execution.reconcile", executionIds });
    }
    return executionIds;
  }

  handleRunnerMessage(msg: RunnerToCoreMessage): void {
    const nowIso = this.#ctx.clock.nowIso();

    switch (msg.type) {
      case "runner.hello":
        return;

      case "execution.accepted": {
        const event = this.#ctx.storage.runInTransaction(() => {
          const run = this.#ctx.storage.getRunByExecutionId(msg.executionId);
          if (!run || !canTransitionRun(run.status, "running")) return null;
          const updated = this.#ctx.storage.updateRunState(run.id, run.version, {
            status: "running",
            worktreePath: msg.worktreePath,
            updatedAt: nowIso,
          });
          if (!updated) return null;
          return this.#ctx.storage.appendWorkspaceEvent({
            eventId: this.#ctx.ids.next("ev"),
            workspaceId: updated.workspaceId,
            at: nowIso,
            entityType: "run",
            entityId: updated.id,
            kind: "run.running",
            version: updated.version,
            payload: { runId: updated.id, worktreePath: msg.worktreePath },
          });
        });
        if (event) this.#dispatcher.emitWorkspaceEvent(event);
        return;
      }

      case "execution.event": {
        const run = this.#ctx.storage.getRunByExecutionId(msg.executionId);
        if (!run) return;
        this.#dispatcher.emitStream(
          run.workspaceId,
          `run:${run.id}`,
          "check.log",
          {
            spoolSeq: msg.spoolSeq,
            kind: msg.kind,
            payload: redactSecrets(msg.payloadJson),
          },
          run.id,
        );
        return;
      }

      case "tool.result": {
        this.#harnessExecutor.resolveToolResult(msg.callId, msg.ok, msg.outputJson);
        return;
      }

      case "approval.requested": {
        const event = this.#ctx.storage.runInTransaction(() => {
          const run = this.#ctx.storage.getRunByExecutionId(msg.executionId);
          if (!run) return null;
          if (canTransitionRun(run.status, "awaiting_approval")) {
            this.#ctx.storage.updateRunState(run.id, run.version, {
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
            expiresAt: new Date(this.#ctx.clock.nowMs() + this.#ctx.approvalTtlMs).toISOString(),
            createdAt: nowIso,
            version: 1,
          };
          this.#ctx.storage.insertApproval(approval);
          return this.#ctx.storage.appendWorkspaceEvent({
            eventId: this.#ctx.ids.next("ev"),
            workspaceId: run.workspaceId,
            at: nowIso,
            entityType: "approval",
            entityId: approval.id,
            kind: "approval.requested",
            version: approval.version,
            payload: { approval },
          });
        });
        if (event) this.#dispatcher.emitWorkspaceEvent(event);
        return;
      }

      case "execution.completed": {
        const event = this.#ctx.storage.runInTransaction(() => {
          const run = this.#ctx.storage.getRunByExecutionId(msg.executionId);
          if (!run) return null;
          if (!canTransitionRun(run.status, msg.outcome)) return null;
          const updated = this.#ctx.storage.updateRunState(run.id, run.version, {
            status: msg.outcome,
            ...(msg.headSha ? { baseSha: msg.headSha } : {}),
            updatedAt: nowIso,
          });
          if (!updated) return null;
          return this.#ctx.storage.appendWorkspaceEvent({
            eventId: this.#ctx.ids.next("ev"),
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
        if (event) this.#dispatcher.emitWorkspaceEvent(event);
        return;
      }

      case "execution.reconcile.result": {
        const events = this.#ctx.storage.runInTransaction(() => {
          const created: WorkspaceEvent[] = [];
          for (const entry of msg.entries) {
            const run = this.#ctx.storage.getRunByExecutionId(entry.executionId);
            if (!run) continue;
            if (entry.state === "unknown" && canTransitionRun(run.status, "unknown")) {
              const updated = this.#ctx.storage.updateRunState(run.id, run.version, {
                status: "unknown",
                updatedAt: nowIso,
              });
              if (updated) {
                created.push(
                  this.#ctx.storage.appendWorkspaceEvent({
                    eventId: this.#ctx.ids.next("ev"),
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
          this.#dispatcher.emitWorkspaceEvent(ev);
        }
        return;
      }

      case "pty.snapshot": {
        this.#ptySnapshots.set(msg.ptyId, msg);
        const pty = this.#ctx.storage.getPtySession(msg.ptyId);
        if (pty) {
          this.#dispatcher.emitStream(
            pty.workspaceId,
            `pty:${msg.ptyId}`,
            "pty.snapshot",
            msg,
            pty.runId,
          );
        }
        return;
      }

      case "pty.data": {
        const pty = this.#ctx.storage.getPtySession(msg.ptyId);
        if (pty) {
          this.#dispatcher.emitStream(
            pty.workspaceId,
            `pty:${msg.ptyId}`,
            "pty.data",
            msg,
            pty.runId,
          );
        }
        return;
      }

      case "pty.exited": {
        const pty = this.#ctx.storage.getPtySession(msg.ptyId);
        if (!pty) return;
        const event = this.#ctx.storage.runInTransaction(() => {
          this.#ctx.storage.updatePtySession(msg.ptyId, { active: false });
          return this.#ctx.storage.appendWorkspaceEvent({
            eventId: this.#ctx.ids.next("ev"),
            workspaceId: pty.workspaceId,
            at: nowIso,
            entityType: "pty",
            entityId: pty.id,
            kind: "pty.exited",
            version: 1,
            payload: { ptyId: pty.id, exitCode: msg.exitCode, signal: msg.signal },
          });
        });
        this.#dispatcher.emitWorkspaceEvent(event);
      }
    }
  }
}
