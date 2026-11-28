import {
  isTerminal,
  runnerMessage,
  runnerProtocolVersion,
  type ServerMessage,
} from "@kipivo/protocol";
import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { ServerWebSocket } from "bun";
import { lockApprovalPolicy, matchApprovalRule } from "./approval-rules";
import { expireDueApprovals, publishApprovalAction } from "./bot-approvals";
import type { Db, Tx } from "./db";
import { approvals, runners, runs } from "./db/schema";
import { commandStillPending, eligibleRunners, nextCommands } from "./dispatch";
import type { NotifyApproval, NotifyRun } from "./push";
import type { Realtime, RunnerSignal } from "./realtime";
import type { NotifyRoutineReport, RoutineReportNotice } from "./routine-report";
import type { RunnerLeases } from "./runner-leases";
import { closeRunner, maintainRunners } from "./runner-maintenance";
import { lockRunner, recordRunnerMessage, tokenActive } from "./runner-messages";

interface Connection {
  id: string;
  runnerId: string;
  queue: Promise<void>;
  helloTimer?: ReturnType<typeof setTimeout>;
  ready: boolean;
  closed: boolean;
  cleanupPush: boolean;
  approvalRequests: boolean;
  wakePending: boolean;
  sent: Map<string, string>;
}
type Socket = ServerWebSocket<Connection>;
const send = (socket: Socket, message: ServerMessage) => socket.sendText(JSON.stringify(message));

export class RunnerGateway {
  private readonly sockets = new Map<string, Socket>();
  private readonly pendingDisconnects = new Set<Promise<void>>();
  private readonly timer: ReturnType<typeof setInterval>;
  private maintenance?: Promise<void>;
  private readonly offSignal: () => void;
  private readonly offRecovery: () => void;
  private stopped = false;

  constructor(
    private readonly db: Db,
    private readonly realtime: Realtime,
    private readonly leases: RunnerLeases,
    private readonly notify: NotifyRun,
    private readonly notifyApproval: NotifyApproval,
    private readonly options: {
      notifyRoutineReport?: NotifyRoutineReport;
      flushChannels?: () => void;
      ensureSandboxRun?: (runId: string) => Promise<unknown>;
      lostGraceMs: number;
      sweepMs: number;
      dispatchTimeoutMs: number;
    },
  ) {
    this.offSignal = realtime.onRunnerSignal((signal) => this.receiveSignal(signal));
    this.offRecovery = realtime.onSubscriptionRecovery(() => {
      // Reconnect restores persisted intents and welcome cleanup after a Pub/Sub gap.
      for (const socket of this.sockets.values()) socket.close(1012, "runner signal bus restored");
    });
    this.timer = setInterval(() => {
      this.maintenance ??= this.maintain()
        .catch((error) => console.error("Runner maintenance failed", error))
        .finally(() => {
          this.maintenance = undefined;
        });
    }, options.sweepMs);
  }

  notifyRoutineReport(report: RoutineReportNotice) {
    this.options.notifyRoutineReport?.(report);
  }

  flushChannels() {
    this.options.flushChannels?.();
  }

  data(runnerId: string): Connection {
    return {
      id: Bun.randomUUIDv7(),
      runnerId,
      queue: Promise.resolve(),
      ready: false,
      closed: false,
      wakePending: false,
      cleanupPush: false,
      approvalRequests: false,
      sent: new Map(),
    };
  }

  async isOnline(runnerId: string) {
    return (await this.leases.owner(runnerId)) !== null;
  }

  private enqueue(socket: Socket, execute: () => Promise<void>) {
    const data = socket.data;
    data.queue = data.queue
      .then(async () => {
        if (!data.closed) await execute();
      })
      .catch((error) => {
        console.error("Runner socket work failed", error);
        socket.close(1011, "runner operation failed");
      });
  }

  readonly websocket = {
    maxPayloadLength: 16 * 1024 * 1024,
    idleTimeout: 60,
    open: (socket: Socket) => {
      socket.data.helloTimer = setTimeout(() => socket.close(1008, "hello required"), 5_000);
    },
    message: (socket: Socket, raw: string | Buffer) => {
      this.enqueue(socket, async () => {
        await this.receive(socket, raw);
      });
    },
    close: (socket: Socket) => {
      const data = socket.data;
      data.closed = true;
      clearTimeout(data.helloTimer);
      if (this.sockets.get(data.runnerId) === socket) this.sockets.delete(data.runnerId);
      if (!data.ready || this.stopped) return;
      const pending = data.queue
        .then(() => this.disconnected(data))
        .catch((error) => console.error("Runner disconnect failed", error))
        .finally(() => {
          this.pendingDisconnects.delete(pending);
        });
      this.pendingDisconnects.add(pending);
    },
  };

  private async receive(socket: Socket, raw: string | Buffer) {
    const data = socket.data;
    if (data.closed) return;
    let json: unknown;
    try {
      json = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
    } catch {
      return socket.close(1007, "invalid JSON");
    }
    const parsed = runnerMessage.safeParse(json);
    if (!parsed.success) return socket.close(1007, "invalid runner message");
    const message = parsed.data;
    if (!data.ready) {
      if (message.type !== "hello") return socket.close(1008, "hello required");
      if (message.protocol_version !== runnerProtocolVersion) {
        send(socket, {
          type: "welcome",
          ok: false,
          protocol_version: runnerProtocolVersion,
          error_code: "protocol_incompatible",
        });
        return socket.close(1008, "protocol_incompatible");
      }
      clearTimeout(data.helloTimer);
      const connected = await this.db.transaction(async (tx) => {
        const runner = await lockRunner(tx, data.runnerId);
        if (
          !runner ||
          runner.kind !== (message.kind ?? "local") ||
          !(await tokenActive(tx, runner.id))
        )
          return;
        const reported = [...new Set(message.active_runs.map(({ run_id }) => run_id))];
        const knownRuns =
          reported.length > 0
            ? await tx
                .select({ id: runs.id, status: runs.status, seq: runs.ackedSeq })
                .from(runs)
                .where(and(eq(runs.runnerId, runner.id), inArray(runs.id, reported)))
            : [];
        await this.leases.change("connect", runner.id, data.id);
        await tx
          .update(runners)
          .set({
            connectionId: data.id,
            disconnectedAt: null,
            capabilities: sql`${JSON.stringify(message.capabilities)}::text::jsonb`,
            lastSeenAt: new Date(),
          })
          .where(eq(runners.id, runner.id));
        return { workspaceId: runner.workspaceId, knownRuns };
      });
      if (!connected) return socket.close(1008, "runner is revoked");
      data.ready = true;
      data.cleanupPush = message.capabilities.cleanup_push === true;
      data.approvalRequests = message.capabilities.approval_requests === true;
      if (data.closed) return;
      const previous = this.sockets.get(data.runnerId);
      this.sockets.set(data.runnerId, socket);
      previous?.close(1008, "runner reconnected");
      send(socket, {
        type: "welcome",
        ok: true,
        protocol_version: runnerProtocolVersion,
        ...(data.approvalRequests && { approval_requests: true }),
        resume: connected.knownRuns
          .filter((run) => !isTerminal(run.status))
          .map((run) => ({ run_id: run.id, last_acked_seq: run.seq })),
        cleanup_run_ids: connected.knownRuns
          .filter((run) => isTerminal(run.status))
          .map((run) => run.id),
      });
      await this.realtime.changed(connected.workspaceId);
      this.receiveSignal({ type: "wake", runnerId: data.runnerId });
      return;
    }
    if (message.type === "hello") return socket.close(1008, "duplicate hello");
    if (message.type === "ping" || message.type === "pong") {
      if ((await this.leases.change("heartbeat", data.runnerId, data.id)) !== 1)
        return socket.close(1008, "connection expired");
      if (message.type === "ping") send(socket, { type: "pong" });
      return;
    }
    if ((await this.leases.owner(data.runnerId)) !== data.id)
      return socket.close(1008, "connection expired");
    const recorded = await recordRunnerMessage(
      this.db,
      this.realtime,
      data,
      message,
      this.notify,
      this.options.notifyRoutineReport,
    );
    if (!recorded.active) return socket.close(1008, "runner is revoked");
    if (recorded.reply) send(socket, recorded.reply);
    if (recorded.approval || (recorded.changed && message.type !== "artifact"))
      this.flushChannels();
    if (recorded.approval?.status === "pending") {
      const { id: approvalId, botId, workspaceId } = recorded.approval;
      this.notifyApproval({ approvalId, botId, workspaceId });
    }
    if (recorded.terminal) await this.sendCleanup(socket, message.run_id);
    if (
      recorded.changed &&
      message.type !== "artifact" &&
      message.type !== "run.approval_request"
    ) {
      data.sent.delete(message.run_id);
      if (message.type !== "run.accepted")
        this.receiveSignal({ type: "wake", runnerId: data.runnerId });
    }
  }

  private async disconnected(connection: Pick<Connection, "runnerId" | "id">) {
    const result = await this.db.transaction(async (tx) => {
      const runner = await lockRunner(tx, connection.runnerId);
      if (!runner || runner.connectionId !== connection.id) return;
      await this.leases.change("disconnect", connection.runnerId, connection.id);
      const requeued = await closeRunner(tx, runner, new Date());
      return { workspaceId: runner.workspaceId, requeued };
    });
    if (result) {
      await this.realtime.changed(result.workspaceId);
      await this.wakeRequeued(result.requeued);
    }
  }

  revoke(runnerId: string) {
    return this.realtime.signalRunner({ type: "revoke", runnerId });
  }

  cleanup(runnerId: string, runId: string) {
    return this.realtime.signalRunner({ type: "cleanup", runnerId, runId });
  }

  approvalDecision(runnerId: string, approvalId: string) {
    return this.realtime.signalRunner({ type: "approval", runnerId, approvalId });
  }

  wake(runnerId: string) {
    return this.realtime.signalRunner({ type: "wake", runnerId });
  }

  async wakeRun(
    projectId: string,
    run: {
      id: string;
      executor: string;
      sandboxComputerId: string | null;
      preferredRunnerId: string | null;
    },
  ) {
    if (run.sandboxComputerId) {
      void this.options.ensureSandboxRun?.(run.id).catch(() => {
        console.error("Failed to prepare Sandbox Computer", { runId: run.id });
      });
      return;
    }
    if (run.preferredRunnerId) await this.wake(run.preferredRunnerId);
    else await this.wakeProject(projectId, run.executor);
  }

  async wakeProject(projectId: string, executor: string) {
    const eligible = await eligibleRunners(this.db, projectId, executor);
    await Promise.all(eligible.map(({ id }) => this.wake(id)));
  }

  private async wakeRequeued(requeued: Awaited<ReturnType<typeof closeRunner>>) {
    const targets = new Map(
      requeued.map((run) => [
        run.sandboxComputerId || run.preferredRunnerId
          ? run.runId
          : `${run.projectId}:${run.executor}`,
        run,
      ]),
    );
    await Promise.all(
      requeued.map(({ workspaceId, runId }) => this.realtime.changed(workspaceId, runId)),
    );
    await Promise.all(
      [...targets.values()].map(({ projectId, runId: id, ...run }) =>
        this.wakeRun(projectId, { id, ...run }),
      ),
    );
  }

  private receiveSignal(signal: RunnerSignal) {
    if (this.stopped) return;
    const socket = this.sockets.get(signal.runnerId);
    if (!socket) return;
    if (signal.type === "revoke") {
      socket.close(1008, "runner is revoked");
    } else if (signal.type === "cleanup") {
      this.enqueue(socket, () => this.sendCleanup(socket, signal.runId));
    } else if (signal.type === "approval") {
      this.enqueue(socket, () => this.sendApprovalDecision(socket, signal.approvalId));
    } else if (!socket.data.wakePending) {
      socket.data.wakePending = true;
      this.enqueue(socket, async () => {
        socket.data.wakePending = false;
        await this.dispatch(socket);
      });
    }
  }

  private async withOwner(socket: Socket, deliver: (tx: Tx) => void | Promise<void>) {
    const { runnerId, id } = socket.data;
    const delivered = await this.db.transaction(async (tx) => {
      const runner = await lockRunner(tx, runnerId);
      if (
        runner?.connectionId !== id ||
        !(await tokenActive(tx, runnerId)) ||
        (await this.leases.owner(runnerId)) !== id ||
        socket.data.closed
      )
        return false;
      await deliver(tx);
      return true;
    });
    if (!delivered && !socket.data.closed) socket.close(1008, "no active runner connection");
  }

  private async sendCleanup(socket: Socket, runId: string) {
    if (!socket.data.cleanupPush) return;
    await this.withOwner(socket, () => {
      if (send(socket, { type: "run.cleanup", run_id: runId }) === 0)
        socket.close(1011, "cleanup delivery failed");
    });
  }

  private async sendApprovalDecision(socket: Socket, approvalId: string) {
    if (!socket.data.approvalRequests) return;
    await this.withOwner(socket, async (tx) => {
      const [row] = await tx
        .select({ approval: approvals, runStatus: runs.status })
        .from(approvals)
        .innerJoin(runs, eq(runs.id, approvals.runId))
        .where(
          and(
            eq(approvals.id, approvalId),
            eq(runs.runnerId, socket.data.runnerId),
            isNotNull(approvals.requestId),
            ne(approvals.status, "pending"),
          ),
        )
        .for("update", { of: runs });
      if (!row?.approval.runId || !row.approval.requestId) return;
      const { approval } = row;
      await lockApprovalPolicy(tx, approval.workspaceId);
      const blocked =
        (await matchApprovalRule(tx, approval.workspaceId, approval.payload.target)) === "block";
      if (
        send(socket, {
          type: "run.approval_decision",
          run_id: row.approval.runId,
          request_id: row.approval.requestId,
          decision:
            row.runStatus === "running" && approval.status === "approved" && !blocked
              ? "approve"
              : "reject",
        }) === 0
      )
        socket.close(1011, "approval decision delivery failed");
    });
  }

  private async dispatch(socket: Socket) {
    const { runnerId, id, sent } = socket.data;
    if ((await this.leases.owner(runnerId)) !== id) {
      socket.close(1008, "connection expired");
      return;
    }
    const next = await nextCommands(
      this.db,
      runnerId,
      id,
      new Date(),
      this.options.dispatchTimeoutMs,
    );
    if (!next) {
      socket.close(1008, "no active runner connection");
      return;
    }
    const commandIds = new Set(next.commands.map((message) => message.run_id));
    for (const runId of sent.keys()) if (!commandIds.has(runId)) sent.delete(runId);
    const pending = next.commands.flatMap((message) => {
      const command = JSON.stringify(message);
      return !next.changed.has(message.run_id) && sent.get(message.run_id) === command
        ? []
        : [{ message, command }];
    });
    if (pending.length) {
      await this.withOwner(socket, async (tx) => {
        const ids = pending.map(({ message }) => message.run_id);
        const current = await tx
          .select({
            id: runs.id,
            status: runs.status,
            headSha: runs.headSha,
            deadline: runs.dispatchDeadline,
          })
          .from(runs)
          .where(and(eq(runs.runnerId, runnerId), inArray(runs.id, ids)))
          .orderBy(runs.id)
          .for("update");
        const byId = new Map(current.map((run) => [run.id, run]));
        for (const { message, command } of pending) {
          if (!commandStillPending(message, byId.get(message.run_id))) continue;
          if (socket.sendText(command) === 0) {
            socket.close(1011, "command delivery failed");
            return;
          }
          sent.set(message.run_id, command);
        }
      });
    }
    await Promise.all(
      [...next.changed].map((runId) => this.realtime.changed(next.workspaceId, runId)),
    );
  }

  private async maintain() {
    const start = Date.now();
    const owner = Bun.randomUUIDv7();
    if (!(await this.leases.takeMaintenance(owner, this.options.sweepMs))) return;
    try {
      const result = await maintainRunners(
        this.db,
        this.leases,
        this.options.lostGraceMs,
        this.notify,
      );
      if (!result) return;
      const { disconnected, requeued, lost } = result;
      for (const { approval, routineReport } of lost) {
        if (routineReport) this.notifyRoutineReport(routineReport);
        if (approval?.status === "pending") {
          const { id: approvalId, botId, workspaceId } = approval;
          this.notifyApproval({ approvalId, botId, workspaceId });
        }
      }
      const expired = await expireDueApprovals(this.db);
      this.flushChannels();
      await Promise.all([
        ...[...new Set(disconnected)].map((workspaceId) => this.realtime.changed(workspaceId)),
        ...lost.map(({ workspaceId, runId }) => this.realtime.changed(workspaceId, runId)),
        ...expired.map((action) =>
          publishApprovalAction({ db: this.db, realtime: this.realtime, gateway: this }, action),
        ),
        this.wakeRequeued(requeued),
      ]);
    } finally {
      await this.leases.finishMaintenance(owner, this.options.sweepMs - (Date.now() - start));
    }
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.offSignal();
    this.offRecovery();
    await this.maintenance;
    const sockets = [...this.sockets.values()];
    for (const socket of sockets) {
      socket.close(1001, "server closing");
      await socket.data.queue;
      await this.disconnected(socket.data);
    }
    await Promise.all(this.pendingDisconnects);
  }
}
