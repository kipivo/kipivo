import { authorizedRun, writableTarget } from "./bot-access.js";
import type { CommandEnvelope } from "@kipivo/protocol/client";
import {
  canTransitionRun,
  type PtySession,
  type ReviewComment,
  type Run,
  type Task,
} from "@kipivo/protocol/domain";
import type { CoreToRunnerMessage } from "@kipivo/protocol/runner";
import { redactSecrets } from "../policy/index.js";
import type { ApprovalCoordinator } from "./approval-coordinator.js";
import type { CommandResult, EngineContext, TxSideEffects } from "./types.js";

/**
 * Executes validated CommandEnvelope bodies inside a single CQRS-Lite storage transaction.
 */
export function executeCommandBody(params: {
  ctx: EngineContext;
  approvals: ApprovalCoordinator;
  envelope: CommandEnvelope;
  nowMs: number;
  nowIso: string;
  txOut: TxSideEffects;
  saveReceipt: (res: CommandResult) => CommandResult;
}): CommandResult {
  const { ctx, approvals, envelope, nowMs, nowIso, txOut, saveReceipt } = params;
  const body = envelope.body;
  const bot = ctx.storage.getWorkspaceBot(envelope.workspaceId);
  const environment = bot ? { environment: bot.environment } : {};
  const denied: CommandResult = {
    ok: false,
    commandId: envelope.commandId,
    code: "UNAUTHORIZED_SCOPE",
    message: "No permission for this execution target",
  };
  if (bot && body.type === "pty.open") return denied;
  if (
    body.type === "check.run" ||
    body.type === "merge.execute" ||
    body.type === "checkpoint.restore" ||
    body.type === "run.steer"
  ) {
    const target = ctx.storage.getRun(body.runId);
    if (!target || target.workspaceId !== envelope.workspaceId || !authorizedRun(ctx, target, bot))
      return denied;
  }

  switch (body.type) {
    case "task.create": {
      const project = ctx.storage.getProject(body.projectId);
      if (!project || project.workspaceId !== envelope.workspaceId) {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "UNAUTHORIZED_SCOPE",
          message: `Project ${body.projectId} not found in workspace ${envelope.workspaceId}`,
        };
      }
      if (!writableTarget(ctx, bot, project.id)) return denied;
      const modelSelectionMode = body.modelSelectionMode ?? (body.modelProfile ? "pinned" : "auto");
      const task: Task = {
        id: ctx.ids.next("task"),
        workspaceId: envelope.workspaceId,
        projectId: body.projectId,
        prompt: redactSecrets(body.prompt),
        ...(body.modelProfile ? { modelProfile: body.modelProfile } : {}),
        modelSelectionMode,
        createdAt: nowIso,
        updatedAt: nowIso,
        version: 1,
      };
      ctx.storage.insertTask(task);
      txOut.emittedEvent = ctx.storage.appendWorkspaceEvent({
        eventId: ctx.ids.next("ev"),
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
      const task = ctx.storage.getTask(body.taskId);
      if (!task || task.workspaceId !== envelope.workspaceId) {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "UNAUTHORIZED_SCOPE",
          message: `Task ${body.taskId} not found in workspace`,
        };
      }
      const project = ctx.storage.getProject(task.projectId);
      if (
        !project ||
        project.workspaceId !== envelope.workspaceId ||
        !writableTarget(ctx, bot, project.id)
      ) {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "UNAUTHORIZED_SCOPE",
          message: `Project ${task.projectId} not found`,
        };
      }
      const runId = ctx.ids.next("run");
      const executionId = ctx.ids.next("exec");
      const executorMode = body.executorMode ?? "api";
      const effectiveModelProfile = body.modelProfile ?? task.modelProfile;
      const effectiveModelMode =
        body.modelSelectionMode ??
        task.modelSelectionMode ??
        (effectiveModelProfile ? "pinned" : "auto");
      const run: Run = {
        id: runId,
        workspaceId: envelope.workspaceId,
        taskId: task.id,
        projectId: project.id,
        executionId,
        ...environment,
        status: "dispatching",
        mode: body.mode ?? "agent",
        harnessState: "idle",
        executorMode,
        ...(effectiveModelProfile ? { modelProfile: effectiveModelProfile } : {}),
        modelSelectionMode: effectiveModelMode,
        parentRunId: null,
        forkFromCheckpointId: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        version: 1,
      };
      ctx.storage.insertRun(run);
      txOut.emittedEvent = ctx.storage.appendWorkspaceEvent({
        eventId: ctx.ids.next("ev"),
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
        ...environment,
        executionId,
        workspaceId: envelope.workspaceId,
        runId,
        projectKind: project.kind,
        rootPath: project.rootPath,
        executorMode,
      };
      ctx.storage.enqueueOutbox(`exec.start:${executionId}`, "runner.send", runnerMsg, nowIso);
      return saveReceipt({
        ok: true,
        commandId: envelope.commandId,
        replayed: false,
        workspaceSeq: txOut.emittedEvent.workspaceSeq,
        data: { runId, executionId },
      });
    }

    case "run.fork": {
      const parentRun = ctx.storage.getRun(body.parentRunId);
      const checkpoint = ctx.storage.getCheckpoint(body.checkpointId);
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
      const project = ctx.storage.getProject(parentRun.projectId);
      if (
        !project ||
        project.workspaceId !== envelope.workspaceId ||
        !writableTarget(ctx, bot, project.id)
      ) {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "UNAUTHORIZED_SCOPE",
          message: `Project ${parentRun.projectId} not found`,
        };
      }
      const runId = ctx.ids.next("run");
      const executionId = ctx.ids.next("exec");
      const executorMode = body.executorMode ?? parentRun.executorMode;
      const effectiveModelProfile = body.modelProfile ?? parentRun.modelProfile;
      const effectiveModelMode =
        body.modelSelectionMode ??
        parentRun.modelSelectionMode ??
        (effectiveModelProfile ? "pinned" : "auto");
      const childRun: Run = {
        id: runId,
        workspaceId: envelope.workspaceId,
        taskId: parentRun.taskId,
        projectId: project.id,
        executionId,
        ...environment,
        status: "dispatching",
        mode: "agent",
        harnessState: "idle",
        executorMode,
        ...(effectiveModelProfile ? { modelProfile: effectiveModelProfile } : {}),
        modelSelectionMode: effectiveModelMode,
        parentRunId: parentRun.id,
        forkFromCheckpointId: checkpoint.id,
        baseSha: checkpoint.commitSha,
        createdAt: nowIso,
        updatedAt: nowIso,
        version: 1,
      };
      ctx.storage.insertRun(childRun);
      txOut.emittedEvent = ctx.storage.appendWorkspaceEvent({
        eventId: ctx.ids.next("ev"),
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
        ...environment,
        executionId,
        workspaceId: envelope.workspaceId,
        runId,
        projectKind: project.kind,
        rootPath: project.rootPath,
        baseSha: checkpoint.commitSha,
        executorMode,
      };
      ctx.storage.enqueueOutbox(`exec.start:${executionId}`, "runner.send", runnerMsg, nowIso);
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
      const run = ctx.storage.getRun(body.runId);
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
      const updated = ctx.storage.updateRunState(run.id, run.version, {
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
      txOut.emittedEvent = ctx.storage.appendWorkspaceEvent({
        eventId: ctx.ids.next("ev"),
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
      ctx.storage.enqueueOutbox(
        `exec.cancel:${updated.executionId}:${updated.version}`,
        "runner.send",
        cancelMsg,
        nowIso,
      );
      txOut.cancelledRunId = updated.id;
      txOut.cancelledReason = body.reason ?? "Run cancelled";
      return saveReceipt({
        ok: true,
        commandId: envelope.commandId,
        replayed: false,
        workspaceSeq: txOut.emittedEvent.workspaceSeq,
        data: { runId: updated.id, status: updated.status },
      });
    }

    case "run.steer": {
      const run = ctx.storage.getRun(body.runId);
      if (!run || run.workspaceId !== envelope.workspaceId) {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "UNAUTHORIZED_SCOPE",
          message: `Run ${body.runId} not found`,
        };
      }
      if (envelope.expectedVersion !== undefined && run.version !== envelope.expectedVersion)
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "STALE_VERSION",
          message: "Run changed before steering",
        };
      if (run.harnessState !== "running" || !["running", "awaiting_approval"].includes(run.status))
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "ALREADY_DECIDED",
          message: "Run cannot receive instructions",
        };
      txOut.emittedEvent = ctx.storage.appendWorkspaceEvent({
        eventId: ctx.ids.next("ev"),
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

    case "approval.respond":
      return approvals.handleRespondCommand(envelope, body, nowMs, nowIso, txOut, saveReceipt);

    case "check.run": {
      const run = ctx.storage.getRun(body.runId);
      if (
        !run ||
        run.workspaceId !== envelope.workspaceId ||
        !run.baseSha ||
        run.status !== "succeeded" ||
        envelope.clientKind !== "local"
      ) {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "UNAUTHORIZED_SCOPE",
          message: "Select a completed local Git run",
        };
      }
      const checkId = ctx.ids.next("check");
      const lastCheck = { checkId, digest: body.digest, status: "running" as const };
      const updated = ctx.storage.updateRunState(run.id, run.version, {
        status: run.status,
        updatedAt: nowIso,
        lastCheck,
      });
      if (!updated)
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "STALE_VERSION",
          message: "Run changed",
        };
      txOut.emittedEvent = ctx.storage.appendWorkspaceEvent({
        eventId: ctx.ids.next("ev"),
        workspaceId: run.workspaceId,
        entityType: "run",
        entityId: run.id,
        kind: "check.started",
        at: nowIso,
        version: updated.version,
        payload: lastCheck,
      });
      const request: CoreToRunnerMessage = {
        type: "check.run",
        executionId: run.executionId,
        checkId,
        digest: body.digest,
        baseSha: run.baseSha,
      };
      ctx.storage.enqueueOutbox(checkId, "runner.send", request, nowIso);
      return saveReceipt({
        ok: true,
        commandId: envelope.commandId,
        replayed: false,
        workspaceSeq: txOut.emittedEvent.workspaceSeq,
        data: { checkId },
      });
    }
    case "merge.execute": {
      if (envelope.clientKind !== "local") {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "UNAUTHORIZED_SCOPE",
          message: "Merging requires a local client",
        };
      }
      const run = ctx.storage.getRun(body.runId);
      if (!run || run.workspaceId !== envelope.workspaceId) {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "UNAUTHORIZED_SCOPE",
          message: `Run ${body.runId} not found`,
        };
      }
      if (
        run.status !== "succeeded" ||
        run.lastCheck?.digest !== body.digest ||
        !["passed", "unconfigured"].includes(run.lastCheck.status)
      ) {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "STALE_VERSION",
          message: "Run checks on the current revision before merging",
        };
      }
      txOut.emittedEvent = ctx.storage.appendWorkspaceEvent({
        eventId: ctx.ids.next("ev"),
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
        digest: body.digest,
      };
      ctx.storage.enqueueOutbox(
        `merge:${run.executionId}:${envelope.commandId}`,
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
      const run = ctx.storage.getRun(body.runId);
      const checkpoint = ctx.storage.getCheckpoint(body.checkpointId);
      if (
        envelope.clientKind !== "local" ||
        !run ||
        !checkpoint ||
        checkpoint.workspaceId !== run.workspaceId ||
        checkpoint.runId !== run.id ||
        !run.worktreePath ||
        run.lastCheck?.status === "running" ||
        !["succeeded", "failed", "interrupted"].includes(run.status)
      ) {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "UNAUTHORIZED_SCOPE",
          message: "Checkpoint or run not found",
        };
      }
      txOut.emittedEvent = ctx.storage.appendWorkspaceEvent({
        eventId: "restore.intent." + envelope.commandId,
        workspaceId: envelope.workspaceId,
        at: nowIso,
        entityType: "checkpoint",
        entityId: checkpoint.id,
        kind: "checkpoint.restore.requested",
        version: 1,
        payload: { runId: run.id, checkpointId: checkpoint.id, restoreId: envelope.commandId },
      });
      const restoreMsg: CoreToRunnerMessage = {
        type: "checkpoint.restore",
        restoreId: envelope.commandId,
        executionId: run.executionId,
        checkpointId: checkpoint.id,
        commitSha: checkpoint.commitSha,
      };
      ctx.storage.enqueueOutbox(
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
      const project = ctx.storage.getProject(body.projectId);
      if (!project || project.workspaceId !== envelope.workspaceId) {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "UNAUTHORIZED_SCOPE",
          message: `Project ${body.projectId} not found`,
        };
      }
      const run = body.runId ? ctx.storage.getRun(body.runId) : null;
      if (
        body.runId &&
        (!run ||
          run.workspaceId !== envelope.workspaceId ||
          run.projectId !== project.id ||
          run.environment)
      )
        return denied;
      const ptyId = ctx.ids.next("pty");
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
      ctx.storage.insertPtySession(pty);
      txOut.emittedEvent = ctx.storage.appendWorkspaceEvent({
        eventId: ctx.ids.next("ev"),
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
      ctx.storage.enqueueOutbox(`pty.open:${ptyId}`, "runner.send", openMsg, nowIso);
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
      const pty = ctx.storage.getPtySession(body.ptyId);
      if (!pty?.active || pty.workspaceId !== envelope.workspaceId) {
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
        ctx.storage.updatePtySession(body.ptyId, { cols: body.cols, rows: body.rows });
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
        ctx.storage.updatePtySession(body.ptyId, { active: false });
        runnerMsg = { type: "pty.close", ptyId: body.ptyId };
      }
      txOut.emittedEvent = ctx.storage.appendWorkspaceEvent({
        eventId: ctx.ids.next("ev"),
        workspaceId: envelope.workspaceId,
        at: nowIso,
        entityType: "pty",
        entityId: body.ptyId,
        kind: body.type,
        version: 1,
        payload: { ptyId: body.ptyId },
      });
      ctx.storage.enqueueOutbox(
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
      const run = ctx.storage.getRun(body.runId);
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
        id: ctx.ids.next("rev"),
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
      ctx.storage.insertReviewComment(comment);
      txOut.emittedEvent = ctx.storage.appendWorkspaceEvent({
        eventId: ctx.ids.next("ev"),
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
        const steerEvent = ctx.storage.appendWorkspaceEvent({
          eventId: ctx.ids.next("ev"),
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
      const existing = ctx.storage.getReviewComment(body.commentId);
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
      if (envelope.expectedVersion !== undefined && existing.version !== envelope.expectedVersion) {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "STALE_VERSION",
          message: `Expected review comment version ${envelope.expectedVersion}, actual ${existing.version}`,
        };
      }
      const resolved = ctx.storage.resolveReviewComment(existing.id, existing.version, nowIso);
      if (!resolved) {
        return {
          ok: false,
          commandId: envelope.commandId,
          code: "ALREADY_DECIDED",
          message: "Concurrent review comment resolution detected",
        };
      }
      txOut.emittedEvent = ctx.storage.appendWorkspaceEvent({
        eventId: ctx.ids.next("ev"),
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
}
