import { rateLimiter } from "./rate-limit";
import { ORPCError } from "@orpc/server";
import { createAuth } from "../auth/auth";
import type { BotServices } from "../bots/bots";
import { createCloudTurns } from "../bots/cloud-turns";
import { createChannelGateway } from "../channels";
import { integrationActions } from "../integrations/actions";
import { integrationRegistry } from "../integrations/registry";
import { log } from "../observability";
import {
  createApprovalPush,
  createBudgetPush,
  createRoutineReportPush,
  createRunPush,
  createTakeoverPush,
} from "../push";
import type { Realtime } from "../realtime";
import { createRpcHandler } from "../rpc";
import { RunnerGateway } from "../runners/runner-gateway";
import { RunnerLeases } from "../runners/runner-leases";
import { createComputerService, type ComputerService } from "../sandbox/computers";
import { createTakeoverService } from "../sandbox/takeover";
import { accountSettings } from "../settings/account";
import type { ServerOptions } from "./options";

export function createServices(options: ServerOptions, realtime: Realtime, databaseName: string) {
  const { db } = options;
  const limiter = rateLimiter(
    realtime.redis,
    databaseName,
    options.rateLimits ??
      (process.env.NODE_ENV === "test" ? { auth: 0, files: 0, rpc: 0 } : undefined),
  );
  const auth = createAuth(db, options.auth, limiter.secondaryStorage);
  const notifyRoutineReport = createRoutineReportPush(db, options.push);
  const notifyApproval = createApprovalPush(db, options.push);
  const flushChannels = () => {
    void channels.flush().catch(() => log("error", "channel_delivery_failed"));
  };
  let computers: ComputerService | undefined;
  const gateway = new RunnerGateway(
    db,
    realtime,
    new RunnerLeases(realtime.redis, databaseName),
    createRunPush(db, options.push),
    notifyApproval,
    {
      notifyRoutineReport,
      flushChannels,
      ensureSandboxRun: async (runId) => computers?.ensureForRun(runId),
      lostGraceMs: options.lostGraceMs ?? 600_000,
      sweepMs: options.sweepMs ?? 20_000,
      storage: options.storage?.adapter,
      dispatchTimeoutMs: options.dispatchTimeoutMs ?? 15_000,
    },
  );
  const mcp = integrationRegistry(db, options.auth.secret);
  const botServices: BotServices = {
    db,
    realtime,
    gateway,
    integrationActions: integrationActions(
      { db, realtime },
      mcp,
      notifyApproval,
      options.mcpExecute,
    ),
  };
  const settings = accountSettings(db, options.settingsSecret ?? options.auth.secret);
  if (options.settingsSecret) botServices.accountSettings = settings;
  const cloud =
    options.botRuntime &&
    createCloudTurns(
      botServices,
      options.botRuntime,
      notifyApproval,
      databaseName,
      createBudgetPush(db, options.push),
    );
  botServices.cloud = cloud;
  const channels = createChannelGateway(botServices, options.telegram ?? {});
  if (options.sandbox) {
    computers = createComputerService(db, {
      ...options.sandbox,
      onRunnerReady: (runnerId) => gateway.wake(runnerId),
    });
  }
  const takeover = createTakeoverService({
    db,
    browser: (computerId, operation, tx) => {
      if (!computers) throw new ORPCError("SERVICE_UNAVAILABLE");
      return computers.browser(computerId, operation, tx);
    },
    changed: (workspaceId, runId) => realtime.changed(workspaceId, runId),
    notifyTakeover: createTakeoverPush(db, options.push),
  });
  const rpc = createRpcHandler(
    botServices,
    auth,
    channels,
    notifyRoutineReport,
    computers,
    takeover,
    mcp,
    settings,
    { revoke: (id) => gateway.revoke(id), storage: options.storage?.adapter },
    options.skillTransport,
  );
  return {
    limiter,
    auth,
    botServices,
    channels,
    computers,
    takeover,
    rpc,
    gateway,
    cloud,
    flushChannels,
  };
}

export type ControlPlaneServices = ReturnType<typeof createServices>;
