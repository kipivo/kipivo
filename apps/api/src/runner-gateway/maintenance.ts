import { expireDueApprovals, publishApprovalAction } from "../bot-approvals";
import type { Db } from "../db";
import type { NotifyApproval, NotifyRun } from "../push";
import type { Realtime } from "../realtime";
import type { RunnerGateway } from "../runner-gateway";
import type { RunnerLeases } from "../runner-leases";
import { type closeRunner, maintainRunners } from "../runner-maintenance";

interface MaintenanceServices {
  db: Db;
  realtime: Realtime;
  leases: RunnerLeases;
  gateway: RunnerGateway;
  notify: NotifyRun;
  notifyApproval: NotifyApproval;
  sweepMs: number;
  lostGraceMs: number;
  wakeRequeued: (runs: Awaited<ReturnType<typeof closeRunner>>) => Promise<void>;
}

export async function maintainGateway({
  db,
  realtime,
  leases,
  gateway,
  notify,
  notifyApproval,
  sweepMs,
  lostGraceMs,
  wakeRequeued,
}: MaintenanceServices) {
  const start = Date.now();
  const owner = Bun.randomUUIDv7();
  if (!(await leases.takeMaintenance(owner, sweepMs))) return;
  try {
    const result = await maintainRunners(db, leases, lostGraceMs, notify);
    if (!result) return;
    const { disconnected, requeued, lost } = result;
    for (const { approval, routineReport } of lost) {
      if (routineReport) gateway.notifyRoutineReport(routineReport);
      if (approval?.status === "pending") {
        const { id: approvalId, botId, workspaceId } = approval;
        notifyApproval({ approvalId, botId, workspaceId });
      }
    }
    const expired = await expireDueApprovals(db);
    gateway.flushChannels();
    await Promise.all([
      ...[...new Set(disconnected)].map((workspaceId) => realtime.changed(workspaceId)),
      ...lost.map(({ workspaceId, runId }) => realtime.changed(workspaceId, runId)),
      ...expired.map((action) => publishApprovalAction({ db, realtime, gateway }, action)),
      wakeRequeued(requeued),
    ]);
  } finally {
    await leases.finishMaintenance(owner, sweepMs - (Date.now() - start));
  }
}
