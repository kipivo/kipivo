import { and, eq, isNotNull } from "drizzle-orm";
import { bindings, runners, runs, tasks } from "@kipivo/db/schema";
import { log } from "../observability";
import type { AssessApproval } from "../bots/auto-approver";
import type { Db } from "@kipivo/db/factory";
import { eligibleRunners } from "./dispatch";
import type { NotifyApproval, NotifyRun } from "../push";
import type { Realtime, RunnerSignal } from "../realtime";
import type { NotifyRoutineReport, RoutineReportNotice } from "../routines/routine-report";
import { RunnerDelivery } from "./runner-gateway/delivery";
import type { StorageAdapter } from "../storage/adapter";
import { maintainGateway } from "./runner-gateway/maintenance";
import {
  receiveRunnerMessage,
  type Connection,
  type SessionServices,
  type Socket,
} from "./runner-gateway/session";
import type { RunnerLeases } from "./runner-leases";
import { closeRunner } from "./runner-maintenance";
import { lockRunner } from "./runner-messages";

export class RunnerGateway {
  private readonly delivery: RunnerDelivery;
  private readonly session: SessionServices;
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
    notify: NotifyRun,
    notifyApproval: NotifyApproval,
    private readonly options: {
      notifyRoutineReport?: NotifyRoutineReport;
      assessApproval?: AssessApproval;
      reviewRun?: (runId: string) => void;
      flushChannels?: () => void;
      progress?: (runId: string) => void;
      ensureSandboxRun?: (runId: string) => Promise<unknown>;
      lostGraceMs: number;
      sweepMs: number;
      storage?: StorageAdapter;
      dispatchTimeoutMs: number;
    },
  ) {
    this.delivery = new RunnerDelivery(db, realtime, leases, options.dispatchTimeoutMs);
    this.session = {
      db,
      realtime,
      leases,
      sockets: this.sockets,
      notify,
      notifyApproval,
      notifyRoutineReport: options.notifyRoutineReport,
      reviewRun: options.reviewRun,
      assessApproval: options.assessApproval,
      flushChannels: () => this.flushChannels(),
      progress: (runId) => this.progress(runId),
      sendCleanup: (socket, runId) => this.delivery.sendCleanup(socket, runId),
      receiveSignal: (signal) => this.receiveSignal(signal),
    };
    this.offSignal = realtime.onRunnerSignal((signal) => this.receiveSignal(signal));
    this.offRecovery = realtime.onSubscriptionRecovery(() => {
      // Reconnect restores persisted intents and welcome cleanup after a Pub/Sub gap.
      for (const socket of this.sockets.values()) socket.close(1012, "runner signal bus restored");
    });
    this.timer = setInterval(() => {
      this.maintenance ??= maintainGateway({
        db,
        realtime,
        leases,
        gateway: this,
        notify,
        notifyApproval,
        sweepMs: options.sweepMs,
        storage: options.storage,
        lostGraceMs: options.lostGraceMs,
        wakeRequeued: (runs) => this.wakeRequeued(runs),
      })
        .catch(() => log("error", "runner_maintenance_failed"))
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
      .catch(() => {
        log("error", "runner_socket_work_failed");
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
        await receiveRunnerMessage(socket, raw, this.session);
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
        .catch(() => log("error", "runner_disconnect_failed"))
        .finally(() => {
          this.pendingDisconnects.delete(pending);
        });
      this.pendingDisconnects.add(pending);
    },
  };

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

  progress(runId: string) {
    this.options.progress?.(runId);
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
    this.progress(run.id);
    if (run.sandboxComputerId) {
      void this.options.ensureSandboxRun?.(run.id).catch(() => {
        log("error", "sandbox_prepare_failed", { run_id: run.id });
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

  async wakeChangedLabels(target: { projectId: string } | { botId: string }) {
    const eligible = await this.db
      .selectDistinct({ id: runners.id })
      .from(runs)
      .innerJoin(tasks, eq(tasks.id, runs.taskId))
      .innerJoin(bindings, eq(bindings.projectId, tasks.projectId))
      .innerJoin(runners, eq(runners.id, bindings.runnerId))
      .where(
        and(
          eq(runs.status, "queued"),
          isNotNull(runners.connectionId),
          "projectId" in target
            ? eq(tasks.projectId, target.projectId)
            : eq(runs.botId, target.botId),
        ),
      );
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
      this.enqueue(socket, () => this.delivery.sendCleanup(socket, signal.runId));
    } else if (signal.type === "approval") {
      this.enqueue(socket, () => this.delivery.sendApprovalDecision(socket, signal.approvalId));
    } else if (!socket.data.wakePending) {
      socket.data.wakePending = true;
      this.enqueue(socket, async () => {
        socket.data.wakePending = false;
        await this.delivery.dispatch(socket);
      });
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
