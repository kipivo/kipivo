import type { StartDaemonOptions } from "./server.js";
import type { DaemonLifetime } from "./daemon-lifetime.js";
import { BotConsultations } from "../bot/bot-consult.js";
import { BotChatRequests } from "../bot/bot-chat-requests.js";
import { BotMcpService } from "../bot/bot-mcp.js";
import { AssistantOperations } from "../assistant/assistant-operations.js";
import { Assistant } from "../assistant/assistant.js";
import { BestOfNCoordinator } from "@kipivo/core";
import { startHost } from "./daemon-host.js";
import { startEngine } from "./daemon-engine.js";
import { startBots } from "./daemon-bots.js";
import { McpClientRuntime } from "../adapters/mcp-client.js";
import { RoutineScheduler } from "./routine-scheduler.js";
export async function createDaemonServices(
  options: StartDaemonOptions,
  stateDir: string,
  lifetime: DaemonLifetime,
) {
  const config = { options, stateDir, lifetime };
  const host = await startHost(config);
  const { storage, fsStorage, clock, hash, ids, ownedRunner, runnerConnected } = host;
  // These callbacks run only after the assistant and scheduler have been wired.
  const core = startEngine(config, host, (routine, nextRunAt) =>
    assistant.recordRoutine(routine, nextRunAt),
  );
  const { engine, folders, executors, studio, providerRegistry, proactive } = core;
  const mcpRuntime = new McpClientRuntime(
    options.mcpFetchImpl ? { fetchImpl: options.mcpFetchImpl } : undefined,
  );

  lifetime.defer(() => mcpRuntime.stop());
  const bestOfN = new BestOfNCoordinator();

  const { botService, botPlans, botJobs, botAutomations, botKnowledge, botAnswer } = startBots(
    config,
    { ...host, ...core },
    (receipt, focused) => assistant.plan(receipt, focused),
  );
  const assistant: Assistant = new Assistant({
    preview: botAnswer.preview,
    operations: new AssistantOperations({
      db: storage,
      service: botService,
      jobs: botJobs,
      registry: providerRegistry,
      folders,
      now: clock.nowMs,
      online: runnerConnected,
    }),
    db: storage,
    studio,
    registry: providerRegistry,
    service: botService,
    executors,
    proactive,
    now: clock.nowMs,
    active: () => botPlans.active(clock.nowMs()),
    desktop: () => botPlans.desktopActive(),
  });

  lifetime.defer(() => assistant.close());
  const scheduler = new RoutineScheduler({
    assistant,
    botKnowledge,
    botAutomations,
    botJobs,
    proactive,
    botPlans,
    intervalMs: options.routineTickIntervalMs ?? 60_000,
    nowMs: clock.nowMs,
  });
  const comparisons = new BotConsultations({
    storage,
    studio,
    registry: providerRegistry,
    folders,
  });
  lifetime.defer(() => comparisons.close());
  const chatRequests = new BotChatRequests(botService);
  const workbenchRequests = new BotChatRequests(botService);
  lifetime.defer(async () => {
    await Promise.all([chatRequests.close(), workbenchRequests.close()]);
  });
  const botMcp = new BotMcpService({
    storage,
    active: (now) => botPlans.active(now),
    nowMs: clock.nowMs,
    ...(options.mcpFetchImpl ? { fetchImpl: options.mcpFetchImpl } : {}),
  });

  lifetime.defer(() => botMcp.close());
  return {
    storage,
    fsStorage,
    clock,
    ids,
    folders,
    proactive,
    mcpRuntime,
    bestOfN,
    engine,
    providerRegistry,
    studio,
    botKnowledge,
    botService,
    botJobs,
    botPlans,
    botAutomations,
    assistant,
    comparisons,
    chatRequests,
    workbenchRequests,
    botMcp,
    hash,
    ownedRunner,
    scheduler,
    runnerConnected,
  };
}
export type DaemonServices = Awaited<ReturnType<typeof createDaemonServices>>;
