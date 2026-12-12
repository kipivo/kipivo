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
    const run = this.#ctx.storage.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    if (!EXECUTABLE_RUN_STATUSES.has(run.status)) {
      throw new Error(`Run ${runId} cannot execute in status "${run.status}"`);
    }
    const task = this.#ctx.storage.getTask(run.taskId);
    if (!task) throw new Error(`Task not found: ${run.taskId}`);
    const project = this.#ctx.storage.getProject(run.projectId);
    if (!project) throw new Error(`Project not found: ${run.projectId}`);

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
        skills: this.#ctx.skills.listAll(),
        signal: controller.signal,
        ...(effectiveModelProfile ? { modelProfile: effectiveModelProfile } : {}),
        modelSelectionMode: effectiveModelSelectionMode,
        executeTool: async (request) => this.#executeBridgedTool(run, request, controller.signal),
        emitStreamChunk: (kind, payload) => {
          this.#dispatcher.emitStream(run.workspaceId, `run:${run.id}`, kind, payload, run.id);
        },
      });

      if (result.resolvedProvider || result.resolvedModelId || result.resolvedProfileName) {
        const nowIso = this.#ctx.clock.nowIso();
        const event = this.#ctx.storage.runInTransaction(() => {
          const latest = this.#ctx.storage.getRun(run.id);
          if (!latest) return null;
          const updated = this.#ctx.storage.updateRunState(latest.id, latest.version, {
            status: latest.status,
            ...(result.resolvedProfileName
              ? { resolvedProfileName: result.resolvedProfileName }
              : {}),
            ...(result.resolvedProvider ? { resolvedProvider: result.resolvedProvider } : {}),
            ...(result.resolvedModelId ? { resolvedModelId: result.resolvedModelId } : {}),
            updatedAt: nowIso,
          });
          if (!updated) return null;
          return this.#ctx.storage.appendWorkspaceEvent({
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

      return {
        summary: redactSecrets(result.summary),
        ...(result.resolvedProfileName ? { resolvedProfileName: result.resolvedProfileName } : {}),
        ...(result.resolvedProvider ? { resolvedProvider: result.resolvedProvider } : {}),
        ...(result.resolvedModelId ? { resolvedModelId: result.resolvedModelId } : {}),
      };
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

    const decision = this.#ctx.policy.evaluate({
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
      const approvalDecision = await this.#approvals.awaitApprovalForTool(
        run,
        request,
        decision.reason,
        signal,
      );
      if (approvalDecision === "deny" || signal.aborted) {
        return {
          ok: false,
          outputJson: JSON.stringify({
            error: signal.aborted ? "Run cancelled" : "Action denied by human approval",
          }),
        };
      }
    }

    const callId = this.#ctx.ids.next("call");
    const responsePromise = new Promise<HarnessToolResponse>((resolve) => {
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
      const timer = setTimeout(() => {
        const waiter = this.#pendingTools.get(callId);
        if (!waiter) return;
        this.#pendingTools.delete(callId);
        waiter.cleanup();
        resolve({
          ok: false,
          outputJson: JSON.stringify({
            error: `Tool "${request.toolName}" timed out after ${this.#ctx.toolTimeoutMs}ms`,
          }),
        });
      }, this.#ctx.toolTimeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.#pendingTools.set(callId, { runId: run.id, resolve, cleanup });
    });

    try {
      await this.#ctx.runner.send({
        type: "tool.exec",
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

    return responsePromise;
  }
}
