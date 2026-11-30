import { startUsageMaintenance } from "../telemetry/maintenance";
import { log } from "../observability";
import type { Realtime } from "../realtime";
import { startRoutineScheduler } from "../routines/routine-scheduler";
import type { ServerOptions } from "./options";
import type { ControlPlaneServices } from "./services";

export function startBackgroundWorkers(
  options: ServerOptions,
  services: ControlPlaneServices,
  realtime: Realtime,
  databaseName: string,
) {
  const { botServices, cloud, closeAnalysis, computers, flushChannels } = services;
  const stopRoutines = startRoutineScheduler(botServices, {
    redis: realtime.redis,
    database: databaseName,
    intervalMs: options.routineIntervalMs,
  });
  const stopUsage = startUsageMaintenance(
    options.db,
    realtime,
    databaseName,
    services.telemetry,
    services.thresholdPush,
  );
  flushChannels();
  cloud?.wake();
  let computerWork: Promise<void> | undefined;
  const computerTimer = computers
    ? setInterval(() => {
        computerWork ??= (async () => {
          await computers.ensureQueued();
          await computers.suspendIdle();
          await computers.maintainHosted();
          await computers.removeDeleted();
        })()
          .catch(() => log("error", "sandbox_maintenance_failed"))
          .finally(() => {
            computerWork = undefined;
          });
      }, options.sandbox?.maintenanceMs ?? 30_000)
    : undefined;
  computerTimer?.unref();

  return async function stopBackgroundWorkers() {
    if (computerTimer) clearInterval(computerTimer);
    await computerWork;
    await stopRoutines();
    await stopUsage();
    await cloud?.close();
    await closeAnalysis();
  };
}
