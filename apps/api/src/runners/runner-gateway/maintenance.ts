import { releaseStaleReservations } from "../../agent/limits";
import { expireDueApprovals, publishApprovalAction } from "../../bots/bot-approvals";
import type { Db } from "@kipivo/db/factory";
import { log, safeError } from "../../observability";
import type { NotifyApproval, NotifyRun } from "../../push";
import type { Realtime } from "../../realtime";
import type { RunnerGateway } from "../runner-gateway";
import type { RunnerLeases } from "../runner-leases";
import { type closeRunner, maintainRunners } from "../runner-maintenance";
import type { StorageAdapter } from "../../storage/adapter";
import { purgeAccountFiles, purgeExpiredFiles } from "../../storage/maintenance";

interface MaintenanceServices {
  db: Db;
  realtime: Realtime;
  leases: RunnerLeases;
  gateway: RunnerGateway;
  notify: NotifyRun;
  notifyApproval: NotifyApproval;
  sweepMs: number;
  lostGraceMs: number;
  storage?: StorageAdapter;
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
  storage,
  wakeRequeued,
}: MaintenanceServices) {
  const start = Date.now();
  const owner = Bun.randomUUIDv7();
  if (!(await leases.takeMaintenance(owner, sweepMs))) return;
  try {
    const result = await maintainRunners(db, leases, lostGraceMs, notify);
    if (!result) return;
    const { disconnected, requeued, lost, expiredCheckpoints } = result;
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
      ...expiredCheckpoints.map(({ workspaceId, runId }) => realtime.changed(workspaceId, runId)),
      ...expired.map((action) => publishApprovalAction({ db, realtime, gateway }, action)),
      wakeRequeued(requeued),
      releaseStaleReservations(db).catch((error) =>
        log("error", "usage_reservation_cleanup_failed", safeError(error)),
      ),
      storage &&
        purgeAccountFiles(db, storage).catch(() =>
          log("error", "deleted_account_file_cleanup_failed"),
        ),
      storage &&
        purgeExpiredFiles(db, storage).catch((error) =>
          log("error", "file_expiry_cleanup_failed", safeError(error)),
        ),
    ]);
  } finally {
    await leases.finishMaintenance(owner, sweepMs - (Date.now() - start));
  }
}
