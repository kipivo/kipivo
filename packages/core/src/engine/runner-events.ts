import { authorizedRun } from "./bot-access.js";
import type { WorkspaceEvent } from "@kipivo/protocol/client";
import { canTransitionRun, type Approval, type Run } from "@kipivo/protocol/domain";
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
  droppedStreams = 0;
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

  #pendingFlush: Promise<number> = Promise.resolve(0);
  flushOutbox(): Promise<number> {
    this.#pendingFlush = this.#pendingFlush.catch(() => 0).then(() => this.#flush());
    return this.#pendingFlush;
  }
  async #flush(): Promise<number> {
    const pending = this.#ctx.storage.listPendingOutbox(-1);
    let dispatched = 0;
    for (const item of pending) {
      if (item.kind === "runner.send") {
        const msg = JSON.parse(item.payloadJson) as CoreToRunnerMessage;
        if (
          msg.type === "execution.start" ||
          msg.type === "merge.execute" ||
          msg.type === "checkpoint.restore" ||
          msg.type === "check.run"
        ) {
          const run = this.#ctx.storage.getRunByExecutionId(msg.executionId);
          if (
            !run ||
            (msg.type === "execution.start" && run.status !== "dispatching") ||
            (msg.type === "merge.execute" && run.status !== "succeeded")
          ) {
            this.#ctx.storage.markOutboxStatus(item.id, "failed", this.#ctx.clock.nowIso());
            continue;
          }
          if (
            !authorizedRun(this.#ctx, run) ||
            (msg.type === "execution.start" && msg.environment !== run.environment)
          ) {
            this.#ctx.storage.markOutboxStatus(item.id, "failed", this.#ctx.clock.nowIso());
            if (msg.type === "execution.start")
              this.#harnessExecutor.interrupt(run.id, "Execution target no longer authorized");
            if (msg.type === "check.run") this.#finishCheck(run, "failed");
            continue;
          }
        }
        if (msg.type === "check.run") {
          const check = this.#ctx.storage.getRunByExecutionId(msg.executionId)?.lastCheck;
          if (check?.status !== "running" || check.checkId !== msg.checkId) {
            this.#ctx.storage.markOutboxStatus(item.id, "failed", this.#ctx.clock.nowIso());
            continue;
          }
        }
        // Claim before I/O. A disconnect leaves an uncertain dispatch, never a retryable write.
        this.#ctx.storage.markOutboxStatus(item.id, "dispatched", this.#ctx.clock.nowIso());
        await this.#ctx.runner.send(msg, item.dedupeKey);
        this.#ctx.storage.markOutboxStatus(item.id, "acked", this.#ctx.clock.nowIso());
        dispatched += 1;
      }
    }
    return dispatched;
  }

  #finishCheck(run: Run, status: "passed" | "failed" | "unconfigured") {
    const check = run.lastCheck;
    if (check?.status !== "running") return;
    const nowIso = this.#ctx.clock.nowIso();
    const event = this.#ctx.storage.runInTransaction(() => {
      const updated = this.#ctx.storage.updateRunState(run.id, run.version, {
        status: run.status,
        lastCheck: { ...check, status },
        updatedAt: nowIso,
      });
      if (updated)
        return this.#ctx.storage.appendWorkspaceEvent({
          eventId: this.#ctx.ids.next("ev"),
          at: nowIso,
          workspaceId: run.workspaceId,
          entityType: "run",
          entityId: run.id,
          version: updated.version,
          kind: status === "failed" ? "check.failed" : "check.completed",
          payload: updated.lastCheck,
        });
    });
    if (event) this.#dispatcher.emitWorkspaceEvent(event);
  }

  // A new Runner can reattach a worktree, but cannot resume a shell check.
  interruptChecks(runs = this.#ctx.storage.listRunsByStatuses(["succeeded"])) {
    for (const run of runs) this.#finishCheck(run, "failed");
  }

  async requestReconcileForActiveRuns(): Promise<string[]> {
    const active = this.#ctx.storage.listRunsByStatuses([
      "dispatching",
      "running",
      "awaiting_approval",
      "cancelling",
    ]);
    const executionIds = active.map((run) => run.executionId);
    // Core alone decides which worktrees are still reviewable after a Runner restart.
    const reviewable = this.#ctx.storage.listRunsByStatuses(["succeeded", "failed", "interrupted"]);
    const ptyIds = this.#ctx.storage.listActivePtyIds();
    const workspaces = [...active, ...reviewable].flatMap((run) => {
      if (!run.worktreePath) return [];
      if (!authorizedRun(this.#ctx, run)) return [];
      const project = this.#ctx.storage.getProject(run.projectId);
      if (!project || (project.kind === "git" && !run.baseSha)) return [];
      return [
        {
          executionId: run.executionId,
          rootPath: project.rootPath,
          ...(run.environment ? { environment: run.environment } : {}),
          worktreePath: run.worktreePath,
          ...(run.baseSha ? { baseSha: run.baseSha } : {}),
          resume: run.status === "running" && run.harnessState === "idle",
        },
      ];
    });
    await this.#ctx.runner.send({
      type: "execution.reconcile",
      executionIds,
      workspaces,
      inventory: { ptyIds },
    });
    for (const ptyId of ptyIds) {
      await this.#ctx.runner.send({ type: "pty.snapshot.request", ptyId });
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
          if (!run || run.status !== "dispatching") return null;
          const updated = this.#ctx.storage.updateRunState(run.id, run.version, {
            status: "running",
            worktreePath: msg.worktreePath,
            ...(msg.baseSha ? { baseSha: msg.baseSha } : {}),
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
        if (event) {
          this.#dispatcher.emitWorkspaceEvent(event);
          this.#harnessExecutor.claim(event.entityId);
        } else {
          const run = this.#ctx.storage.getRunByExecutionId(msg.executionId);
          if (!run || !["running", "awaiting_approval", "cancelling"].includes(run.status))
            void this.#ctx.runner
              .send({ type: "execution.release", executionId: msg.executionId })
              .catch(() => {});
        }
        return;
      }

      case "execution.event": {
        const run = this.#ctx.storage.getRunByExecutionId(msg.executionId);
        if (!run) {
          this.droppedStreams++;
          return;
        }
        if (msg.kind === "check.completed" || msg.kind === "check.failed") {
          let data: { checkId?: string; ok?: boolean; unconfigured?: boolean };
          try {
            data = JSON.parse(msg.payloadJson);
          } catch {
            return;
          }
          const check = run.lastCheck;
          if (!check || check.status !== "running" || data?.checkId !== check.checkId) return;
          const status =
            msg.kind === "check.completed" && data.ok === true
              ? data.unconfigured
                ? "unconfigured"
                : "passed"
              : "failed";
          this.#finishCheck(run, status);
        }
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

      case "checkpoint.created":
      case "checkpoint.restored": {
        const storage = this.#ctx.storage;
        const event = storage.runInTransaction(() => {
          const run = storage.getRunByExecutionId(msg.executionId);
          if (!run) return null;
          const workspaceId = run.workspaceId;
          if (msg.type === "checkpoint.created") {
            const id = "cp_" + msg.callId;
            if (
              storage.getCheckpoint(id) ||
              !storage.hasWorkspaceEvent(workspaceId, "checkpoint.intent." + msg.callId, run.id)
            )
              return null;
            const checkpoint = {
              id,
              workspaceId,
              runId: run.id,
              commitSha: msg.commitSha,
              label: "Checkpoint " + msg.commitSha.slice(0, 8),
              createdAt: nowIso,
            };
            storage.insertCheckpoint(checkpoint);
            return storage.appendWorkspaceEvent({
              eventId: this.#ctx.ids.next("ev"),
              workspaceId,
              entityType: "checkpoint",
              entityId: id,
              version: 1,
              at: nowIso,
              kind: "checkpoint.created",
              payload: checkpoint,
            });
          }
          const eventId = "restore.result." + msg.restoreId;
          if (
            storage.getCheckpoint(msg.checkpointId)?.runId !== run.id ||
            !storage.hasWorkspaceEvent(
              workspaceId,
              "restore.intent." + msg.restoreId,
              msg.checkpointId,
            ) ||
            storage.hasWorkspaceEvent(workspaceId, eventId, msg.checkpointId)
          )
            return null;
          return storage.appendWorkspaceEvent({
            eventId,
            workspaceId,
            entityType: "checkpoint",
            entityId: msg.checkpointId,
            version: 1,
            at: nowIso,
            kind: msg.ok ? "checkpoint.restored" : "checkpoint.restore.failed",
            payload: { runId: run.id, checkpointId: msg.checkpointId, restoreId: msg.restoreId },
          });
        });
        if (event) this.#dispatcher.emitWorkspaceEvent(event);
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
          if (run.status === "succeeded" && msg.outcome === "failed") {
            return this.#ctx.storage.appendWorkspaceEvent({
              eventId: this.#ctx.ids.next("ev"),
              workspaceId: run.workspaceId,
              at: nowIso,
              entityType: "run",
              entityId: run.id,
              kind: "merge.failed",
              version: run.version,
              payload: { runId: run.id },
            });
          }
          const outcome =
            msg.outcome === "succeeded" && run.status === "succeeded" && msg.headSha
              ? "merged"
              : msg.outcome;
          if (!canTransitionRun(run.status, outcome)) return null;
          const updated = this.#ctx.storage.updateRunState(run.id, run.version, {
            status: outcome,
            harnessState: "finished",
            ...(msg.headSha ? { headSha: msg.headSha } : {}),
            updatedAt: nowIso,
          });
          if (!updated) return null;
          return this.#ctx.storage.appendWorkspaceEvent({
            eventId: this.#ctx.ids.next("ev"),
            workspaceId: updated.workspaceId,
            at: nowIso,
            entityType: "run",
            entityId: updated.id,
            kind: `run.${outcome}`,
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
        if (msg.activeCheckIds) {
          const active = new Set(msg.activeCheckIds);
          this.interruptChecks(
            this.#ctx.storage
              .listRunsByStatuses(["succeeded"])
              .filter((r) => r.lastCheck && !active.has(r.lastCheck.checkId)),
          );
        }
        for (const entry of msg.entries) {
          const run = this.#ctx.storage.getRunByExecutionId(entry.executionId);
          if (!run || !this.#ctx.onRunClaimed || this.#harnessExecutor.isActive(run.id)) continue;
          if (
            run.harnessState === "claimed" ||
            run.harnessState === "running" ||
            run.status === "cancelling"
          ) {
            this.#harnessExecutor.interrupt(run.id, "Interrupted during restart");
          } else if (entry.state === "running" && run.status === "running") {
            this.#harnessExecutor.claim(run.id);
          }
        }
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
        const pty = this.#ctx.storage.getPtySession(msg.ptyId);
        if (!pty) {
          this.droppedStreams++;
          return;
        }
        this.#ptySnapshots.set(msg.ptyId, msg);
        this.#dispatcher.emitStream(
          pty.workspaceId,
          `pty:${msg.ptyId}`,
          "pty.snapshot",
          msg,
          pty.runId,
        );
        return;
      }

      case "pty.data": {
        const pty = this.#ctx.storage.getPtySession(msg.ptyId);
        if (!pty) {
          this.droppedStreams++;
          return;
        }
        this.#dispatcher.emitStream(
          pty.workspaceId,
          `pty:${msg.ptyId}`,
          "pty.data",
          msg,
          pty.runId,
        );
        return;
      }

      case "pty.exited": {
        this.#ptySnapshots.delete(msg.ptyId);
        const pty = this.#ctx.storage.getPtySession(msg.ptyId);
        if (!pty?.active) return;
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
