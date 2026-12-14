import { BotMcpService } from "../bot/bot-mcp.js";
import type { DaemonHost, HostConfig } from "./daemon-host.js";
import type { EngineServices } from "./daemon-engine.js";
import type { Assistant } from "../assistant/assistant.js";
import { BotService } from "@kipivo/core";
import { BotAutomationService } from "../bot/bot-automations.js";
import { BotKnowledgeService } from "../bot/bot-knowledge.js";
import { BotJobService } from "../bot/bot-jobs.js";
import { BotPlanService } from "../bot/bot-plans.js";
import { createBotAnswer } from "../bot/bot-answer.js";

export function startBots(
  { stateDir, lifetime, options }: HostConfig,
  services: DaemonHost & EngineServices,
  gate: Assistant["plan"],
) {
  const {
    storage,
    clock,
    hash,
    ids,
    runnerConnected,
    runnerCapacity,
    engine,
    providerRegistry,
    folders,
    studio,
  } = services;
  const botKnowledge = new BotKnowledgeService({
    storage,
    folders,
    nowMs: clock.nowMs,
    active: (now) => botPlans.active(now),
  });

  lifetime.defer(() => botKnowledge.close());
  let botAutomationsRef: BotAutomationService | undefined;
  const botMcp = new BotMcpService({
    storage,
    stateDir,
    active: (now) => botPlans.active(now),
    nowMs: clock.nowMs,
    ...(options.mcpFetchImpl ? { fetchImpl: options.mcpFetchImpl } : {}),
  });

  lifetime.defer(() => botMcp.close());
  const botAnswer = createBotAnswer({
    pi: botMcp.pi,
    registry: providerRegistry,
    storage,
    folders,
    skills: engine.skills,
    knowledge: botKnowledge,
    studio,
    automations: () => botAutomationsRef,
    nowMs: clock.nowMs,
  });
  const botService = new BotService({
    store: storage.bots,
    hash,
    storage,
    engine,
    clock,
    ids,
    folders,
    pauseFolder: (ws, id, project) => {
      storage.assistant.unbind(ws, id, project);
      storage.botPlans.pauseFolder(ws, id, project);
      storage.botAutomations.pauseFolder(ws, id, project);
    },
    modelProfile(name) {
      const profiles = providerRegistry.listWithStatus();
      const chosen = name
        ? profiles.find((p) => p.name === name)
        : (profiles.find((p) => p.hasApiKey) ?? profiles[0]);
      if (!chosen) throw new Error("BOT_PROFILE_NOT_FOUND");
      return chosen.name;
    },
    model: botAnswer,
    runnerAvailable: runnerConnected,
  });
  const botPlans: BotPlanService = new BotPlanService({
    gate,
    stateDir,
    storage,
    nowMs: clock.nowMs,
    isBusy: (id, thread) => botService.isBusy(id, thread),
  });

  const shared = {
    storage,
    botService,
    engine,
    nowMs: clock.nowMs,
    active: (now: number) => botPlans.active(now),
    provider: (name: string) => providerRegistry.listWithStatus().find((p) => p.name === name),
  };
  const botJobs = new BotJobService({ ...shared, runnerCapacity });
  lifetime.defer(() => botJobs.close());
  const botAutomations = new BotAutomationService({
    scheduledTools: (scope) => botMcp.pi.scheduled(scope),
    ...shared,
    validFolder: (folder) => folders.valid(folder),
  });
  botAutomationsRef = botAutomations;
  lifetime.defer(() => botAutomations.close());
  return { botService, botPlans, botJobs, botAutomations, botKnowledge, botAnswer, botMcp };
}
