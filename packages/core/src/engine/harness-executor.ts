import { fileBeforeImage, previewFile, type FilePreview } from "./file-preview.js";
import { authorizedRun } from "./bot-access.js";
import type { Run } from "@kipivo/protocol/domain";
import { redactSecrets } from "../policy/index.js";
import type { HarnessToolRequest, HarnessToolResponse } from "../ports/index.js";
import type { ApprovalCoordinator } from "./approval-coordinator.js";
import type { StreamDispatcher } from "./stream-dispatcher.js";
import type { EngineContext, PendingToolWaiter } from "./types.js";

const EXECUTABLE_RUN_STATUSES = new Set(["queued", "dispatching", "running"]);

/**
 * Manages Harness run execution lifecycle: re-entrancy guards, status checks,
 * try/finally grant cleanup, AbortSignal propagation, bridged tool timeouts,
 * and Runner disconnect recovery.
 */
export class HarnessExecutor {
  readonly #ctx: EngineContext;
  readonly #approvals: ApprovalCoordinator;
  readonly #dispatcher: StreamDispatcher;
  readonly #activeHarnessRuns = new Map<string, AbortController>();
  readonly #pendingTools = new Map<string, PendingToolWaiter>();

  constructor(ctx: EngineContext, approvals: ApprovalCoordinator, dispatcher: StreamDispatcher) {
    this.#ctx = ctx;
    this.#approvals = approvals;
    this.#dispatcher = dispatcher;
  }

  #disposed = false;
  claim(id: string) {
    const { storage, onRunClaimed, clock } = this.#ctx;
    if (!onRunClaimed || this.#disposed) return;
    const claimed = storage.runInTransaction(() => {
      const run = storage.runs.get(id);
      if (!run || run.status !== "running" || run.harnessState !== "idle" || !run.worktreePath)
        return null;
      return storage.runs.updateState({
        id,
        expectedVersion: run.version,
        patch: {
          status: "running",
          harnessState: run.mode === "worktree_only" ? "finished" : "claimed",
          updatedAt: clock.nowIso(),
        },
      });
    });
    if (claimed?.mode === "worktree_only") this.#release(claimed);
    else if (claimed) onRunClaimed(id);
  }

  #release(run: Run) {
    void this.#ctx.runner
      .send({ type: "execution.release", executionId: run.executionId })
      .catch(() => {
        /* Disconnected Runner owns no reusable slots. */
      });
  }

  isActive(id: string) {
    return this.#activeHarnessRuns.has(id);
  }

  interrupt(id: string, reason: string) {
    this.cancelRun(id, reason);
    this.#approvals.expireOrphans(id);
    this.#finish(id, "interrupted", reason);
  }

  #finish(id: string, status: "interrupted" | "failed" | "succeeded", summary: string) {
    if (this.#disposed || !this.#ctx.onRunClaimed) return;
    const { storage, clock, ids } = this.#ctx;
    const at = clock.nowIso();
    const outcome = storage.runInTransaction(() => {
      const run = storage.runs.get(id);
      if (
        !run ||
        !["dispatching", "running", "awaiting_approval", "cancelling"].includes(run.status)
      )
        return null;
      const result = run.status === "cancelling" ? "cancelled" : status;
      const updated = storage.runs.updateState({
        id,
        expectedVersion: run.version,
        patch: {
          status: result,
          harnessState: "finished",
          summary: redactSecrets(summary),
          updatedAt: at,
        },
      });
      if (!updated) return null;
      const ev = storage.events.append({
        eventId: ids.next("ev"),
        workspaceId: updated.workspaceId,
        at,
        entityType: "run",
        entityId: id,
        kind: "run." + result,
        version: updated.version,
        payload: { runId: id, outcome: result },
      });
      return { updated, ev };
    });
    if (outcome) {
      this.#release(outcome.updated);
      this.#dispatcher.emitWorkspaceEvent(outcome.ev);
    }
  }

  async executeHarnessRun(runId: string): Promise<{
    summary: string;
    resolvedProfileName?: string;
    resolvedProvider?: string;
    resolvedModelId?: string;
  }> {
    if (!this.#ctx.harness) {
      throw new Error("No HarnessAdapterPort configured on KipivoCoreEngine");
    }
    if (this.#activeHarnessRuns.has(runId)) {
      throw new Error(`Run ${runId} is already executing`);
    }
    const run = this.#ctx.storage.runs.get(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    if (!EXECUTABLE_RUN_STATUSES.has(run.status)) {
      throw new Error(`Run ${runId} cannot execute in status "${run.status}"`);
    }
    const task = this.#ctx.storage.tasks.get(run.taskId);
    if (!task) throw new Error(`Task not found: ${run.taskId}`);
    const bot = this.#ctx.storage.bots.forWorkspace(run.workspaceId);
    if (!authorizedRun(this.#ctx, run, bot)) {
      this.#finish(run.id, "failed", "Bot target no longer authorized");
      throw new Error("UNAUTHORIZED_SCOPE");
    }
    const project = this.#ctx.storage.projects.get(run.projectId);
    if (!project) throw new Error(`Project not found: ${run.projectId}`);

    if (run.mode === "worktree_only" || this.#disposed) throw new Error("Run is not executable");
    if (
      this.#ctx.onRunClaimed &&
      (run.harnessState !== "claimed" ||
        run.status !== "running" ||
        !this.#ctx.storage.runs.updateState({
          id: run.id,
          expectedVersion: run.version,
          patch: {
            status: "running",
            harnessState: "running",
            updatedAt: this.#ctx.clock.nowIso(),
          },
        }))
    ) {
      throw new Error("Run has no pending claim");
    }
    const controller = new AbortController();
    this.#activeHarnessRuns.set(run.id, controller);

    const effectiveModelProfile = run.modelProfile ?? task.modelProfile;
    const effectiveModelSelectionMode =
      run.modelSelectionMode ??
      task.modelSelectionMode ??
      (effectiveModelProfile ? "pinned" : "auto");

    try {
      const result = await this.#ctx.harness.runSession({
        run,
        task,
        project,
        skills: this.#ctx.skills.listAll().filter((s) => !bot || bot.skills.includes(s.name)),
        signal: controller.signal,
        canRetry: () =>
          !controller.signal.aborted && !this.#ctx.storage.runs.get(run.id)?.retryBlocked,
        reportModel: (profile, provider, modelId) => {
          if (controller.signal.aborted) return;
          const latest = this.#ctx.storage.runs.get(run.id);
          if (!latest) return;
          const at = this.#ctx.clock.nowIso();
          const event = this.#ctx.storage.events.append({
            eventId: this.#ctx.ids.next("ev"),
            workspaceId: run.workspaceId,
            at,
            entityType: "run",
            entityId: run.id,
            kind: "run.model_selected",
            version: latest.version,
            payload: { profile, provider, modelId },
          });
          this.#dispatcher.emitWorkspaceEvent(event);
        },
        ...(effectiveModelProfile ? { modelProfile: effectiveModelProfile } : {}),
        modelSelectionMode: effectiveModelSelectionMode,
        executeTool: async (request) => this.#executeBridgedTool(run, request, controller.signal),
        emitStreamChunk: (kind, payload) => {
          this.#dispatcher.emitStream({
            workspaceId: run.workspaceId,
            streamId: `run:${run.id}`,
            kind,
            payload,
            runId: run.id,
          });
        },
      });

      if (this.#disposed || (this.#ctx.onRunClaimed && controller.signal.aborted))
        throw new Error("Execution interrupted");
      if (result.resolvedProvider || result.resolvedModelId || result.resolvedProfileName) {
        const nowIso = this.#ctx.clock.nowIso();
        const event = this.#ctx.storage.runInTransaction(() => {
          const latest = this.#ctx.storage.runs.get(run.id);
          if (!latest) return null;
          const updated = this.#ctx.storage.runs.updateState({
            id: latest.id,
            expectedVersion: latest.version,
            patch: {
              status: latest.status,
              ...(result.resolvedProfileName
                ? { resolvedProfileName: result.resolvedProfileName }
                : {}),
              ...(result.resolvedProvider ? { resolvedProvider: result.resolvedProvider } : {}),
              ...(result.resolvedModelId ? { resolvedModelId: result.resolvedModelId } : {}),
              updatedAt: nowIso,
            },
          });
          if (!updated) return null;
          return this.#ctx.storage.events.append({
            eventId: this.#ctx.ids.next("ev"),
            workspaceId: updated.workspaceId,
            at: nowIso,
            entityType: "run",
            entityId: updated.id,
            kind: "run.model_resolved",
            version: updated.version,
            payload: {
              runId: updated.id,
              resolvedProfileName: updated.resolvedProfileName,
              resolvedProvider: updated.resolvedProvider,
              resolvedModelId: updated.resolvedModelId,
              modelSelectionMode: updated.modelSelectionMode,
            },
          });
        });
        if (event) this.#dispatcher.emitWorkspaceEvent(event);
      }

      this.#finish(run.id, "succeeded", result.summary);
      return {
        summary: redactSecrets(result.summary),
        ...(result.resolvedProfileName ? { resolvedProfileName: result.resolvedProfileName } : {}),
        ...(result.resolvedProvider ? { resolvedProvider: result.resolvedProvider } : {}),
        ...(result.resolvedModelId ? { resolvedModelId: result.resolvedModelId } : {}),
      };
    } catch (error) {
      this.#finish(
        run.id,
        "failed",
        controller.signal.aborted
          ? "Execution interrupted"
          : error instanceof Error && error.message.includes("Missing API key.")
            ? "Missing API key. Save it in Settings → Provider Keys."
            : "Agent execution failed",
      );
      throw error;
    } finally {
      this.#activeHarnessRuns.delete(run.id);
      this.#ctx.policy.clearRunGrants(run.id);
      this.cleanupPendingForRun(run.id, "Harness run finished");
    }
  }

  resolveToolResult(callId: string, ok: boolean, outputJson: string): void {
    const waiter = this.#pendingTools.get(callId);
    if (!waiter) return;
    this.#pendingTools.delete(callId);
    waiter.cleanup();
    waiter.resolve({
      ok,
      outputJson: redactSecrets(outputJson),
    });
  }

  cancelRun(runId: string, reason = "Run cancelled"): void {
    const controller = this.#activeHarnessRuns.get(runId);
    controller?.abort(reason);
    this.cleanupPendingForRun(runId, reason);
  }

  handleRunnerDisconnect(reason = "Runner disconnected"): number {
    let released = 0;
    for (const [callId, waiter] of this.#pendingTools) {
      this.#pendingTools.delete(callId);
      waiter.cleanup();
      waiter.resolve({
        ok: false,
        outputJson: JSON.stringify({ error: `Runner disconnected: ${reason}` }),
      });
      released += 1;
    }
    return released;
  }

  cleanupPendingForRun(runId: string, reason: string): void {
    this.#approvals.cancelPendingForRun(runId);
    for (const [callId, waiter] of this.#pendingTools) {
      if (waiter.runId === runId) {
        this.#pendingTools.delete(callId);
        waiter.cleanup();
        waiter.resolve({
          ok: false,
          outputJson: JSON.stringify({ error: reason }),
        });
      }
    }
  }

  dispose(): void {
    this.#disposed = true;
    for (const [runId, controller] of this.#activeHarnessRuns) {
      controller.abort("Core engine disposed");
      this.cleanupPendingForRun(runId, "Core engine disposed");
      this.#ctx.policy.clearRunGrants(runId);
    }
    this.#activeHarnessRuns.clear();
    this.handleRunnerDisconnect("Core engine disposed");
  }

  async #executeBridgedTool(
    run: Run,
    request: HarnessToolRequest,
    signal: AbortSignal,
  ): Promise<HarnessToolResponse> {
    if (signal.aborted) {
      return {
        ok: false,
        outputJson: JSON.stringify({ error: "Run cancelled" }),
      };
    }

    // The adapter must not be able to mutate an operation while it awaits approval.
    request = structuredClone(request);
    const blocked = await this.#authorizeTool(run, request, signal);
    if (blocked) return blocked;
    if (signal.aborted)
      return { ok: false, outputJson: JSON.stringify({ error: "Run cancelled" }) };
    return this.#dispatchTool(run, request, signal);
  }
  async #authorizeTool(
    run: Run,
    request: HarnessToolRequest,
    signal: AbortSignal,
  ): Promise<HarnessToolResponse | undefined> {
    const decision = this.#ctx.policy.evaluate({
      bot: run.environment !== undefined,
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
      let filePreview: FilePreview | undefined;
      const readTarget = async () => {
        const path = request.targetPath;
        if (!path || request.arguments.path !== path) return undefined;
        return fileBeforeImage(
          await this.#executeBridgedTool(
            run,
            { toolName: "read", targetPath: path, arguments: { path } },
            signal,
          ),
        );
      };
      const fingerprint = (text: string | null) => this.#ctx.hash.sha256Hex(JSON.stringify(text));
      if (request.toolName === "write" || request.toolName === "edit") {
        const before = await readTarget();
        const diff = before === undefined ? undefined : previewFile(request, before);
        if (before === undefined || !diff)
          return {
            ok: false,
            outputJson: JSON.stringify({
              error: "Cannot preview this change. Check the file and use a smaller edit.",
            }),
          };
        filePreview = { digest: fingerprint(before), diff };
      }
      const approvalDecision = await this.#approvals.awaitApprovalForTool(run, request, {
        reason: decision.reason,
        signal,
        onTimeout: () => {
          this.cancelRun(run.id, "Approval timed out");
          this.#finish(run.id, "failed", "Approval timed out");
        },
        filePreview,
      });
      // A denied Bot handoff ends here, even if the agent could return a normal final message.
      if (approvalDecision === "deny" && !signal.aborted && run.environment !== undefined) {
        const reason = "Action denied by human approval";
        this.cancelRun(run.id, reason);
        this.#finish(run.id, "failed", reason);
        return { ok: false, outputJson: JSON.stringify({ error: reason }) };
      }
      if (approvalDecision === "deny" || signal.aborted) {
        return {
          ok: false,
          outputJson: JSON.stringify({
            error: signal.aborted ? "Run cancelled" : "Action denied by human approval",
          }),
        };
      }
      if (filePreview) {
        const current = await readTarget();
        if (current === undefined || fingerprint(current) !== filePreview.digest || signal.aborted)
          return {
            ok: false,
            outputJson: JSON.stringify({
              error: "File changed during approval. Request a fresh review.",
            }),
          };
      }
    }
  }
  #recordToolIntent(run: Run, request: HarnessToolRequest, callId: string) {
    if (!["read", "grep", "git_diff"].includes(request.toolName)) {
      const intent = this.#ctx.storage.runInTransaction(() => {
        const latest = this.#ctx.storage.runs.get(run.id);
        if (
          !latest ||
          (!latest.retryBlocked &&
            !this.#ctx.storage.runs.updateState({
              id: run.id,
              expectedVersion: latest.version,
              patch: {
                status: latest.status,
                retryBlocked: true,
                updatedAt: this.#ctx.clock.nowIso(),
              },
            }))
        ) {
          throw new Error("Cannot record tool dispatch");
        }
        if (request.toolName !== "checkpoint_create") return null;
        return this.#ctx.storage.events.append({
          eventId: "checkpoint.intent." + callId,
          workspaceId: run.workspaceId,
          entityType: "run",
          entityId: run.id,
          at: this.#ctx.clock.nowIso(),
          kind: "checkpoint.requested",
          version: latest.version,
          payload: { callId },
        });
      });
      if (intent) this.#dispatcher.emitWorkspaceEvent(intent);
    }
  }
  #waitForTool(
    runId: string,
    callId: string,
    { signal, toolName }: { signal: AbortSignal; toolName: string },
  ) {
    return new Promise<HarnessToolResponse>((resolve) => {
      const onAbort = () => {
        const waiter = this.#pendingTools.get(callId);
        if (!waiter) return;
        this.#pendingTools.delete(callId);
        waiter.cleanup();
        resolve({
          ok: false,
          outputJson: JSON.stringify({ error: "Run cancelled while executing tool" }),
        });
      };
      const cancelTimeout = this.#ctx.clock.schedule(this.#ctx.toolTimeoutMs, () => {
        const waiter = this.#pendingTools.get(callId);
        if (!waiter) return;
        this.#pendingTools.delete(callId);
        waiter.cleanup();
        resolve({
          ok: false,
          outputJson: JSON.stringify({
            error: `Tool "${toolName}" timed out after ${this.#ctx.toolTimeoutMs}ms`,
          }),
        });
      });
      const cleanup = () => {
        cancelTimeout();
        signal.removeEventListener("abort", onAbort);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.#pendingTools.set(callId, { runId, resolve, cleanup });
    });
  }
  async #dispatchTool(
    run: Run,
    request: HarnessToolRequest,
    signal: AbortSignal,
  ): Promise<HarnessToolResponse> {
    if (run.environment && !authorizedRun(this.#ctx, run)) {
      return {
        ok: false,
        outputJson: JSON.stringify({ error: "Bot target no longer authorized" }),
      };
    }
    const callId = this.#ctx.ids.next("call");
    this.#recordToolIntent(run, request, callId);
    const responsePromise = this.#waitForTool(run.id, callId, {
      signal,
      toolName: request.toolName,
    });

    try {
      await this.#ctx.runner.send({
        type: "tool.exec",
        timeoutMs: this.#ctx.toolTimeoutMs,
        executionId: run.executionId,
        callId,
        toolName: request.toolName,
        argumentsJson: JSON.stringify(request.arguments),
      });
    } catch (err) {
      const waiter = this.#pendingTools.get(callId);
      if (waiter) {
        this.#pendingTools.delete(callId);
        waiter.cleanup();
      }
      return {
        ok: false,
        outputJson: JSON.stringify({
          error: err instanceof Error ? err.message : "Failed to dispatch tool to runner",
        }),
      };
    }

    const response = await responsePromise;
    if (request.toolName === "checkpoint_create" && response.ok) {
      const checkpoint = this.#ctx.storage.checkpoints.get("cp_" + callId);
      if (checkpoint)
        return {
          ...response,
          outputJson: JSON.stringify({
            commitSha: checkpoint.commitSha,
            committed: true,
            checkpointId: checkpoint.id,
          }),
        };
    }
    return response;
  }
}
