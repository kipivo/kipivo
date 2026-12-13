import type { Body, CommandParams } from "./commands/context.js";
import { canTransitionRun, type Approval, type Run } from "@kipivo/protocol/domain";
import type { CoreToRunnerMessage } from "@kipivo/protocol/runner";
import { buildRunGrantKey, computeApprovalDigest, redactSecrets } from "../policy/index.js";
import type { FilePreview } from "./file-preview.js";
import type { HarnessToolRequest } from "../ports/index.js";
import type { StreamDispatcher } from "./stream-dispatcher.js";
import type {
  CommandResult,
  EngineContext,
  PendingApprovalWaiter,
  TxSideEffects,
} from "./types.js";

/**
 * Coordinates digest-bound human approvals, run-scoped grants, and pending
 * approval promises across commands and harness tool execution.
 */
export class ApprovalCoordinator {
  readonly #ctx: EngineContext;
  readonly #dispatcher: StreamDispatcher;
  readonly #pendingApprovals = new Map<string, PendingApprovalWaiter>();

  constructor(ctx: EngineContext, dispatcher: StreamDispatcher) {
    this.#ctx = ctx;
    this.#dispatcher = dispatcher;
  }

  // Only the authenticated local client can query a live operation. Never persist its command text.
  preview(workspaceId: string, id: string, digest: string): string | null {
    const waiter = this.#pendingApprovals.get(id);
    if (!waiter) return null;
    const approval = this.#ctx.storage.approvals.get(id);
    if (
      !approval ||
      approval.workspaceId !== workspaceId ||
      approval.status !== "pending" ||
      approval.digest !== digest ||
      approval.runId !== waiter.runId ||
      Date.parse(approval.expiresAt) <= this.#ctx.clock.nowMs()
    )
      return null;
    const currentDigest = computeApprovalDigest(this.#ctx.hash, waiter.actionKind, {
      targetPath: waiter.targetPath ?? null,
      arguments: waiter.arguments,
      ...(waiter.filePreview ? { beforeDigest: waiter.filePreview.digest } : {}),
    });
    if (currentDigest !== digest) return null;
    if (waiter.filePreview) return waiter.filePreview.diff;
    const value =
      waiter.actionKind === "bash" || waiter.actionKind === "shell"
        ? waiter.arguments.cmd
        : waiter.targetPath;
    return typeof value === "string" && value.length ? redactSecrets(value) : null;
  }

  handleRespondCommand(
    {
      envelope,
      nowMs,
      nowIso,
      txOut,
      saveReceipt,
    }: Pick<CommandParams, "envelope" | "nowMs" | "nowIso" | "txOut" | "saveReceipt">,
    body: Body<"approval.respond">,
  ): CommandResult {
    const approval = this.#ctx.storage.approvals.get(body.approvalId);
    if (!approval || approval.workspaceId !== envelope.workspaceId) {
      return {
        ok: false,
        commandId: envelope.commandId,
        code: "UNAUTHORIZED_SCOPE",
        message: `Approval ${body.approvalId} not found`,
      };
    }
    if (body.scopeGrant === "run" && this.#ctx.storage.bots.forWorkspace(envelope.workspaceId)) {
      return {
        ok: false,
        commandId: envelope.commandId,
        code: "UNAUTHORIZED_SCOPE",
        message: "Bot approvals are single-use",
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
    if (Date.parse(approval.expiresAt) <= nowMs) {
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
    if (envelope.expectedVersion !== undefined && approval.version !== envelope.expectedVersion) {
      return {
        ok: false,
        commandId: envelope.commandId,
        code: "STALE_VERSION",
        message: `Expected approval version ${envelope.expectedVersion}, actual ${approval.version}`,
      };
    }

    const nextStatus = body.decision === "allow" ? "allowed" : "denied";
    const resolved = this.#ctx.storage.approvals.resolve({
      id: approval.id,
      expectedVersion: approval.version,
      status: nextStatus,
      resolvedAt: nowIso,
    });
    if (!resolved) {
      return {
        ok: false,
        commandId: envelope.commandId,
        code: "ALREADY_DECIDED",
        message: "Concurrent approval resolution detected",
      };
    }

    const run = this.#ctx.storage.runs.get(approval.runId);
    if (run && run.status === "awaiting_approval") {
      this.#ctx.storage.runs.updateState({
        id: run.id,
        expectedVersion: run.version,
        patch: {
          status: "running",
          updatedAt: nowIso,
        },
      });
    }

    txOut.emittedEvent = this.#ctx.storage.events.append({
      eventId: this.#ctx.ids.next("ev"),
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
    this.#ctx.storage.outbox.enqueue({
      dedupeKey: `approval.resolved:${resolved.id}`,
      kind: "runner.send",
      payload: runnerMsg,
      nowIso,
    });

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

  resolvePendingWaiter(signal: NonNullable<TxSideEffects["resolvedApprovalSignal"]>): void {
    const waiter = this.#pendingApprovals.get(signal.approvalId);
    if (!waiter) return;
    this.#pendingApprovals.delete(signal.approvalId);
    if (signal.decision === "allow" && signal.scopeGrant === "run") {
      this.#ctx.policy.grantForRun(
        waiter.runId,
        buildRunGrantKey({ actionKind: waiter.actionKind, arguments: waiter.arguments }),
      );
    }
    waiter.resolve(signal.decision);
  }

  #expire(id: string) {
    const at = this.#ctx.clock.nowIso();
    const event = this.#ctx.storage.runInTransaction(() => {
      const a = this.#ctx.storage.approvals.get(id);
      if (!a || a.status !== "pending") return;
      const updated = this.#ctx.storage.approvals.resolve({
        id,
        expectedVersion: a.version,
        status: "expired",
        resolvedAt: at,
      });
      if (updated)
        return this.#ctx.storage.events.append({
          eventId: this.#ctx.ids.next("ev"),
          workspaceId: a.workspaceId,
          at,
          entityType: "approval",
          entityId: id,
          kind: "approval.expired",
          version: updated.version,
          payload: { runId: a.runId },
        });
    });
    if (event) this.#dispatcher.emitWorkspaceEvent(event);
  }
  expireOrphans(runId: string): void {
    const run = this.#ctx.storage.runs.get(runId);
    if (!run) return;
    for (const approval of this.#ctx.storage.approvals.list(run.workspaceId)) {
      if (approval.runId === runId && approval.status === "pending") this.#expire(approval.id);
    }
  }

  cancelPendingForRun(runId: string): void {
    for (const [approvalId, waiter] of this.#pendingApprovals) {
      if (waiter.runId === runId) {
        this.#expire(approvalId);
        this.#pendingApprovals.delete(approvalId);
        waiter.resolve("deny");
      }
    }
  }

  async awaitApprovalForTool(
    run: Run,
    request: HarnessToolRequest,
    {
      reason,
      signal,
      onTimeout,
      filePreview,
    }: { reason: string; signal: AbortSignal; onTimeout: () => void; filePreview?: FilePreview },
  ): Promise<"allow" | "deny"> {
    if (signal.aborted) return "deny";
    const nowIso = this.#ctx.clock.nowIso();
    const expiresAt = new Date(this.#ctx.clock.nowMs() + this.#ctx.approvalTtlMs).toISOString();
    const digest = computeApprovalDigest(this.#ctx.hash, request.toolName, {
      targetPath: request.targetPath ?? null,
      arguments: request.arguments,
      ...(filePreview ? { beforeDigest: filePreview.digest } : {}),
    });

    const approval: Approval = {
      id: this.#ctx.ids.next("apr"),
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

    const event = this.#ctx.storage.runInTransaction(() => {
      const latestRun = this.#ctx.storage.runs.get(run.id);
      if (latestRun && canTransitionRun(latestRun.status, "awaiting_approval")) {
        this.#ctx.storage.runs.updateState({
          id: latestRun.id,
          expectedVersion: latestRun.version,
          patch: {
            status: "awaiting_approval",
            updatedAt: nowIso,
          },
        });
      }
      this.#ctx.storage.approvals.insert(approval);
      return this.#ctx.storage.events.append({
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

    const decisionPromise = new Promise<"allow" | "deny">((resolve) => {
      const clear = this.#ctx.clock.schedule(this.#ctx.approvalTtlMs, () => {
        if (!this.#pendingApprovals.has(approval.id)) return;
        this.#expire(approval.id);
        onTimeout();
      });
      const onAbort = () => {
        clear();
        this.#expire(approval.id);
        if (this.#pendingApprovals.delete(approval.id)) {
          resolve("deny");
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.#pendingApprovals.set(approval.id, {
        resolve: (decision) => {
          clear();
          signal.removeEventListener("abort", onAbort);
          resolve(decision);
        },
        ...(filePreview ? { filePreview } : {}),
        actionKind: request.toolName,
        ...(request.targetPath !== undefined ? { targetPath: request.targetPath } : {}),
        arguments: request.arguments,
        runId: run.id,
      });
    });

    this.#dispatcher.emitWorkspaceEvent(event);
    return decisionPromise;
  }
}
