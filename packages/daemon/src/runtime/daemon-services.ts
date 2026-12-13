import type { StartDaemonOptions } from "./server.js";
import type { DaemonLifetime } from "./daemon-lifetime.js";
import { BotConsultations } from "../bot/bot-consult.js";
import { BotChatRequests } from "../bot/bot-chat-requests.js";
import { BotMcpService } from "../bot/bot-mcp.js";
import { createBotFolders } from "../bot/bot-folders.js";
import { AssistantOperations } from "../assistant/assistant-operations.js";
import { Assistant } from "../assistant/assistant.js";
import { AssistantExecutors } from "../assistant/assistant-executors.js";
import { BotStudio } from "../bot/bot-studio.js";
import { BotAutomationService } from "../bot/bot-automations.js";
import { BotKnowledgeService } from "../bot/bot-knowledge.js";
import { BotJobService } from "../bot/bot-jobs.js";
import { BotPlanService } from "../bot/bot-plans.js";
import { createBotAnswer } from "../bot/bot-answer.js";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BestOfNCoordinator,
  BotService,
  KipivoCoreEngine,
  type ClockPort,
  type HashPort,
  type IdGeneratorPort,
  type RunnerPort,
} from "@kipivo/core";
import { LocalFsStorage, SqliteStorage } from "@kipivo/storage";
import { McpClientRuntime } from "../adapters/mcp-client.js";
import { PiHarnessAdapter } from "../adapters/pi-harness.js";
import { ProactiveOrchestrator } from "../assistant/proactive.js";
import { compileHarnessRunPrompt } from "../assistant/run-context-compiler.js";
import { ProviderRegistry } from "../adapters/provider-config.js";
import { RoutineScheduler } from "./routine-scheduler.js";
import { LocalRunnerClient } from "../adapters/runner-process.js";
import {
  defaultSkillDiscoveryRoots,
  discoverSkillsIntoRegistry,
} from "../adapters/skills-loader.js";

export async function createDaemonServices(
  options: StartDaemonOptions,
  stateDir: string,
  lifetime: DaemonLifetime,
) {
  const storage = new SqliteStorage({
    dbPath: path.join(stateDir, "core.db"),
    resetOnSchemaMismatch: options.resetOnSchemaMismatch ?? false,
  });
  lifetime.defer(() => storage.close());
  const fsStorage = new LocalFsStorage(path.join(stateDir, "fs"));
  fsStorage.recoverImports((id) => !!storage.workspaces.get(id));
  fsStorage.gcOrphanedStaging();

  let ownedRunner: LocalRunnerClient | null = null;
  let runnerPort: RunnerPort;
  if (options.runner) {
    runnerPort = options.runner;
  } else if (options.runnerBinaryPath) {
    ownedRunner = new LocalRunnerClient({
      binaryPath: options.runnerBinaryPath,
      ...(options.maxConcurrency ? { maxConcurrency: options.maxConcurrency } : {}),
      stateDir: path.join(stateDir, "runner"),
    });
    await ownedRunner.start();
    lifetime.defer((reason) => ownedRunner?.shutdown(reason));
    runnerPort = ownedRunner;
  } else {
    runnerPort = createNoopRunnerPort();
  }

  const clock: ClockPort = {
    schedule(ms, cb) {
      const timer = setTimeout(cb, ms);
      return () => clearTimeout(timer);
    },
    nowMs: () => Date.now(),
    nowIso: () => new Date().toISOString(),
  };
  const ids: IdGeneratorPort = {
    next: (prefix) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
  };
  const hash: HashPort = {
    sha256Hex: (input) => createHash("sha256").update(input).digest("hex"),
  };

  let proactiveRef: ProactiveOrchestrator | null = null;
  const resolveLocalSecret = (secretKeyName: string): string | undefined => {
    const vaultPath = path.join(stateDir, "secrets.vault.json");
    if (!fs.existsSync(vaultPath)) return undefined;
    try {
      const parsed = JSON.parse(fs.readFileSync(vaultPath, "utf8")) as Record<string, string>;
      return parsed[secretKeyName];
    } catch {
      return undefined;
    }
  };
  const providerRegistry = new ProviderRegistry(stateDir, resolveLocalSecret);
  const studio = new BotStudio(storage, providerRegistry);
  const executors = new AssistantExecutors(storage, stateDir);
  const fallbackHarness =
    options.harness ??
    new PiHarnessAdapter({
      meter: (ctx, profile, chars) => {
        const bot = storage.bots.forWorkspace(ctx.run.workspaceId);
        if (bot)
          return studio.start(bot, profile, { projectId: ctx.run.projectId, kind: "run", chars });
      },
      getProviderPool: () => providerRegistry.getPoolSnapshot(),
      resolveApiKeyForProfile: (profile) => providerRegistry.resolveApiKeyForProfile(profile),
      transcripts: fsStorage,
      resolveApiKey: resolveLocalSecret,
      compileRunPrompt: (ctx) =>
        proactiveRef ? compileHarnessRunPrompt(storage, proactiveRef, ctx) : ctx.task.prompt,
    });
  const harness = executors.wrap(fallbackHarness);
  const folders = createBotFolders(stateDir);
  const engine: KipivoCoreEngine = new KipivoCoreEngine({
    botFolders: folders,
    ...(options.approvalTtlMs ? { approvalTtlMs: options.approvalTtlMs } : {}),
    onRunClaimed(id) {
      queueMicrotask(() => {
        if (!lifetime.stopped)
          void engine.executeHarnessRun(id).catch(() => {
            /* Core records the terminal outcome. */
          });
      });
    },
    storage,
    runner: runnerPort,
    clock,
    ids,
    hash,
    harness,
  });

  lifetime.defer(() => engine.dispose());
  discoverSkillsIntoRegistry(
    engine.skills,
    defaultSkillDiscoveryRoots({
      homeDir: os.homedir(),
      globalDir: path.join(stateDir, "skills"),
      ...(options.projectRootForSkills ? { projectRoot: options.projectRootForSkills } : {}),
    }),
  );

  const proactive: ProactiveOrchestrator = new ProactiveOrchestrator({
    recordRoutine: (routine, nextRunAt) => assistant.recordRoutine(routine, nextRunAt),
    storage,
    skills: engine.skills,
    stateDir,
    nowMs: clock.nowMs,
    ...(options.decisionProvider ? { decisionProvider: options.decisionProvider } : {}),
    ...(options.notificationPolicy ? { notificationPolicy: options.notificationPolicy } : {}),
  });
  proactiveRef = proactive;

  const mcpRuntime = new McpClientRuntime(
    options.mcpFetchImpl ? { fetchImpl: options.mcpFetchImpl } : undefined,
  );

  lifetime.defer(() => mcpRuntime.stop());
  const bestOfN = new BestOfNCoordinator();
  const botKnowledge = new BotKnowledgeService({
    storage,
    folders,
    nowMs: clock.nowMs,
    active: (now) => botPlans.active(now),
  });

  lifetime.defer(() => botKnowledge.close());
  const botAnswer = createBotAnswer({
    registry: providerRegistry,
    storage,
    folders,
    skills: engine.skills,
    knowledge: botKnowledge,
    studio,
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
    runnerAvailable: () => Boolean(ownedRunner?.connected || options.runner),
  });
  const botPlans: BotPlanService = new BotPlanService({
    gate: (receipt, focused) => assistant.plan(receipt, focused),
    stateDir,
    storage,
    nowMs: clock.nowMs,
    isBusy: (id, thread) => botService.isBusy(id, thread),
  });
  const botJobs = new BotJobService({
    runnerCapacity: () => ownedRunner?.maxConcurrency ?? options.maxConcurrency ?? 4,
    storage,
    botService,
    engine,
    nowMs: clock.nowMs,
    active: (now) => botPlans.active(now),
    provider: (name) => providerRegistry.listWithStatus().find((p) => p.name === name),
  });

  lifetime.defer(() => botJobs.close());
  const botAutomations = new BotAutomationService({
    storage,
    botService,
    engine,
    nowMs: clock.nowMs,
    active: (now) => botPlans.active(now),
    provider: (name) => providerRegistry.listWithStatus().find((p) => p.name === name),
    validFolder: (folder) => folders.valid(folder),
  });

  lifetime.defer(() => botAutomations.close());
  const assistant = new Assistant({
    preview: botAnswer.preview,
    operations: new AssistantOperations({
      db: storage,
      service: botService,
      jobs: botJobs,
      registry: providerRegistry,
      folders,
      now: clock.nowMs,
      online: () => Boolean(ownedRunner?.connected || options.runner),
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
  const runnerConnected = () => (ownedRunner ? ownedRunner.connected : Boolean(options.runner));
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

function createNoopRunnerPort(): RunnerPort {
  return {
    async send() {},
    onMessage() {
      return () => {};
    },
  };
}
