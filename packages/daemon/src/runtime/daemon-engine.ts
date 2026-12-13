import type { DaemonHost, HostConfig } from "./daemon-host.js";
import type { ProactiveOrchestratorOptions } from "../assistant/proactive.js";
import { KipivoCoreEngine } from "@kipivo/core";
import { createBotFolders } from "../bot/bot-folders.js";
import { AssistantExecutors } from "../assistant/assistant-executors.js";
import { BotStudio } from "../bot/bot-studio.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PiHarnessAdapter } from "../adapters/pi-harness.js";
import { ProactiveOrchestrator } from "../assistant/proactive.js";
import { compileHarnessRunPrompt } from "../assistant/run-context-compiler.js";
import { ProviderRegistry } from "../adapters/provider-config.js";
import {
  defaultSkillDiscoveryRoots,
  discoverSkillsIntoRegistry,
} from "../adapters/skills-loader.js";

function createProviders(stateDir: string) {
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
  return { resolveLocalSecret, providerRegistry };
}
export function startEngine(
  { options, stateDir, lifetime }: HostConfig,
  { storage, fsStorage, runnerPort, clock, hash, ids }: DaemonHost,
  recordRoutine: ProactiveOrchestratorOptions["recordRoutine"],
) {
  const { resolveLocalSecret, providerRegistry } = createProviders(stateDir);
  let proactiveRef: ProactiveOrchestrator | null = null;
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
    recordRoutine,
    storage,
    skills: engine.skills,
    stateDir,
    nowMs: clock.nowMs,
    ...(options.decisionProvider ? { decisionProvider: options.decisionProvider } : {}),
    ...(options.notificationPolicy ? { notificationPolicy: options.notificationPolicy } : {}),
  });
  proactiveRef = proactive;

  return { engine, executors, proactive, providerRegistry, studio, folders };
}
export type EngineServices = ReturnType<typeof startEngine>;
