import { createIssueSync } from "../issues/sync";
import { createTelemetry } from "../telemetry/transport";
import { createSandboxMeter } from "../billing/sandbox-meter";
import { createStripeBilling } from "../billing/stripe";
import { autoApprover } from "../bots/auto-approver";
import { createMetrics } from "./metrics";
import { rateLimiter } from "./rate-limit";
import { ORPCError } from "@orpc/server";
import { createReadOnlyAnalysis } from "../agent/read-only";
import { createAuth } from "../auth/auth";
import type { BotServices } from "../bots/bots";
import { createCloudTurns } from "../bots/cloud-turns";
import { refineMemorySuggestions } from "../bots/memory-suggestions";
import { createWebhooks } from "../channels/webhooks";
import { createChannelGateway } from "../channels";
import { integrationActions } from "../integrations/actions";
import { integrationRegistry } from "../integrations/registry";
import { log } from "../observability";
import {
  createApprovalPush,
  createBudgetPush,
  createRoutineReportPush,
  createRunPush,
  createRunProgressPush,
  createTakeoverPush,
  createThresholdPush,
} from "../push";
import type { Realtime } from "../realtime";
import { createRpcHandler } from "../rpc";
import { reviewRun } from "../runners/ai-review";
import { RunnerGateway } from "../runners/runner-gateway";
import { RunnerLeases } from "../runners/runner-leases";
import { createComputerService, type ComputerService } from "../sandbox/computers";
import { createTakeoverService } from "../sandbox/takeover";
import { accountSettings } from "../settings/account";
import type { ServerOptions } from "./options";

export function createServices(
  options: ServerOptions,
  realtime: Realtime,
  databaseName: string,
  runtime: NonNullable<ServerOptions["runtime"]>,
) {
  const { db } = options;
  const telemetry = createTelemetry(options.telemetry);
  const billing = options.billing && createStripeBilling(db, options.billing, options.auth.baseUrl);
  const limiter = rateLimiter(
    realtime.redis,
    databaseName,
    options.rateLimits ?? (runtime.testing ? { auth: 0, files: 0, rpc: 0 } : undefined),
  );
  const auth = createAuth(db, options.auth, runtime, limiter.secondaryStorage);
  const settings = accountSettings(db, options.settingsSecret ?? options.auth.secret);
  const analysisAbort = new AbortController();
  const analyze = createReadOnlyAnalysis(
    db,
    analysisAbort.signal,
    options.botRuntime,
    options.settingsSecret ? settings : undefined,
  );
  const analysisWork = new Set<Promise<void>>();
  function scheduleAnalysis(work: () => Promise<void>, failureEvent: string) {
    if (analysisAbort.signal.aborted) return;
    const pending = work()
      .catch(() => log("warn", failureEvent))
      .finally(() => analysisWork.delete(pending));
    analysisWork.add(pending);
  }
  async function closeAnalysis() {
    analysisAbort.abort();
    await Promise.all(analysisWork);
  }
  const metrics = createMetrics(options.metricsToken);
  const push = {
    ...options.push,
    redis: realtime.redis,
    database: databaseName,
    changed: (workspaceId: string) => realtime.changed(workspaceId),
    warn: (fields: Parameters<NonNullable<NonNullable<ServerOptions["push"]>["warn"]>>[0]) => {
      metrics.pushFailure();
      telemetry.pushFailure();
      if (options.push?.warn) options.push.warn(fields);
      else log("warn", fields.event, { code: fields.code });
    },
  };
  const assessApproval = autoApprover(analyze);
  const notifyRoutineReport = createRoutineReportPush(db, push);
  const notifyApproval = createApprovalPush(db, push);
  const pushRunProgress = createRunProgressPush(db, push);
  const issueSync = createIssueSync(
    db,
    options.settingsSecret ?? options.auth.secret,
    options.auth.baseUrl,
    options.issueTransport,
  );
  const flushChannels = () => {
    void issueSync.flush().catch(() => log("error", "issue_delivery_failed"));
    void channels.flush().catch(() => log("error", "channel_delivery_failed"));
  };
  let computers: ComputerService | undefined;
  const gateway = new RunnerGateway(
    db,
    realtime,
    new RunnerLeases(realtime.redis, databaseName),
    createRunPush(db, push),
    notifyApproval,
    {
      notifyRoutineReport,
      assessApproval,
      reviewRun: (runId) =>
        scheduleAnalysis(() => reviewRun(db, realtime, analyze, runId), "ai_review_failed"),
      flushChannels,
      progress: (runId) => scheduleAnalysis(() => pushRunProgress(runId), "run_progress_failed"),
      ensureSandboxRun: async (runId) => computers?.ensureForRun(runId),
      lostGraceMs: options.lostGraceMs ?? 600_000,
      sweepMs: options.sweepMs ?? 20_000,
      storage: options.storage?.adapter,
      dispatchTimeoutMs: options.dispatchTimeoutMs ?? 15_000,
    },
  );
  const mcp = integrationRegistry(
    db,
    options.settingsSecret ?? options.auth.secret,
    options.auth.secret,
  );
  const botServices: BotServices = {
    db,
    realtime,
    gateway,
    refineSuggestions: (runId) =>
      scheduleAnalysis(
        () => refineMemorySuggestions(db, realtime, analyze, runId),
        "memory_suggestion_refinement_failed",
      ),
    integrationActions: integrationActions(
      { db, realtime },
      mcp,
      notifyApproval,
      options.mcpExecute,
      assessApproval,
    ),
  };
  if (options.settingsSecret) botServices.accountSettings = settings;
  const cloud =
    options.botRuntime &&
    createCloudTurns(
      botServices,
      options.botRuntime,
      notifyApproval,
      databaseName,
      createBudgetPush(db, push),
      notifyRoutineReport,
    );
  botServices.cloud = cloud;
  const channels = createChannelGateway(
    botServices,
    options.channelAdapters ?? options.telegram ?? {},
  );
  if (options.sandbox) {
    computers = createComputerService(db, {
      ...options.sandbox,
      meter:
        options.sandbox.provider.kind === "fly" && options.billing
          ? createSandboxMeter(db, options.billing.catalog.sandboxMicrocentsPerSecond)
          : undefined,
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
    notifyTakeover: createTakeoverPush(db, push),
  });
  const webhooks = createWebhooks(
    botServices,
    options.settingsSecret ?? options.auth.secret,
    options.auth.baseUrl,
  );
  const rpc = createRpcHandler(
    botServices,
    auth,
    channels,
    notifyRoutineReport,
    computers,
    takeover,
    mcp,
    settings,
    {
      revoke: (id) => gateway.revoke(id),
      storage: options.storage?.adapter,
      baseUrl: options.auth.baseUrl,
    },
    options.skillTransport,
    webhooks,
    { baseUrl: options.auth.baseUrl, email: options.auth.email, storage: options.storage?.adapter },
    options.settingsSecret ?? options.auth.secret,
    billing,
  );
  return {
    metrics,
    telemetry,
    thresholdPush: createThresholdPush(db, push),
    billing,
    limiter,
    settings,
    auth,
    botServices,
    channels,
    webhooks,
    issueSync,
    computers,
    takeover,
    rpc,
    gateway,
    cloud,
    closeAnalysis,
    flushChannels,
  };
}

export type ControlPlaneServices = ReturnType<typeof createServices>;
