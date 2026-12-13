import { BotConsultations } from "./bot-consult.js";
import { BotChatRequests } from "./bot-chat-requests.js";
import { withBotErrors } from "./bot-errors.js";
import { BotMcpService, createBotMcpRouter } from "./bot-mcp.js";
import { BotMcpEndpointSchema } from "@kipivo/protocol/domain";
import { createBotWorkbenchRouter } from "./bot-workbench.js";
import { createBotFolders, outsideProfiles } from "./bot-folders.js";
import { BotStudio, studioRouter } from "./bot-studio.js";
import { createBotLibraryRouter } from "./bot-library.js";
import { BotAutomationService, createBotAutomationRouter } from "./bot-automations.js";
import { BotKnowledgeService, createBotKnowledgeRouter } from "./bot-knowledge.js";
import { BotJobService, createBotJobRouter } from "./bot-jobs.js";
import { BotPlanService, createBotPlanRouter } from "./bot-plans.js";
import { readSource } from "./bot-search.js";
import { createBotAnswer } from "./bot-answer.js";
import { reviewRun } from "./review.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { coreContract } from "@kipivo/contract/core";
import {
  PolicyEngine,
  BestOfNCoordinator,
  BotService,
  KipivoCoreEngine,
  type ClockPort,
  type HarnessAdapterPort,
  type HashPort,
  type IdGeneratorPort,
  type RunnerPort,
} from "@kipivo/core";
import { CLIENT_PROTOCOL_VERSION } from "@kipivo/protocol/client";
import {
  createDiagnosticBundle,
  createOnlineBackup,
  exportWorkspaceBundle,
  importWorkspaceBundle,
  LocalFsStorage,
  readWorkspaceExportFile,
  SqliteStorage,
  verifyBackupSnapshot,
  writeDiagnosticBundleFile,
  writeWorkspaceExportFile,
} from "@kipivo/storage";
import { implement, ORPCError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/node";
import { McpClientRuntime } from "./mcp-client.js";
import { PiHarnessAdapter } from "./pi-harness.js";
import {
  ProactiveOrchestrator,
  type DecisionProvider,
  type NotificationPolicyConfig,
} from "./proactive.js";
import { profileIdentity, ProviderRegistry } from "./provider-config.js";
import { RoutineScheduler } from "./routine-scheduler.js";
import { StdioRunnerClient } from "./runner-process.js";
import { defaultSkillDiscoveryRoots, discoverSkillsIntoRegistry } from "./skills-loader.js";

export interface DaemonRuntimeInfo {
  pid: number;
  hostId: string;
  socketPath: string;
  token: string;
  version: string;
  startedAt: string;
}

export interface StartDaemonOptions {
  stateDir?: string;
  socketPath?: string;
  runnerBinaryPath?: string;
  maxConcurrency?: number;
  approvalTtlMs?: number;
  runner?: RunnerPort;
  harness?: HarnessAdapterPort;
  projectRootForSkills?: string;
  hostId?: string;
  resetOnSchemaMismatch?: boolean;
  decisionProvider?: DecisionProvider;
  notificationPolicy?: NotificationPolicyConfig;
  routineTickIntervalMs?: number;
  mcpFetchImpl?: typeof fetch;
}

export interface RunningDaemon {
  info: DaemonRuntimeInfo;
  engine: KipivoCoreEngine;
  proactive: ProactiveOrchestrator;
  mcpRuntime: McpClientRuntime;
  scheduler: RoutineScheduler;
  storage: SqliteStorage;
  fsStorage: LocalFsStorage;
  stop: (reason?: string) => Promise<void>;
}

const DAEMON_VERSION = "0.0.1-canary.0";

export async function startDaemon(options: StartDaemonOptions = {}): Promise<RunningDaemon> {
  const stateDir = options.stateDir ?? path.join(os.homedir(), ".kipivo");
  const runDir = path.join(stateDir, "run");
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });

  // macOS sockaddr_un has only 104 bytes, often shorter than a scoped state path.
  const socketDir =
    !options.socketPath &&
    process.platform !== "win32" &&
    Buffer.byteLength(path.join(runDir, "core.sock")) >= 103
      ? fs.mkdtempSync("/tmp/kipivo-")
      : undefined;
  const socketPath =
    options.socketPath ??
    (process.platform === "win32"
      ? `\\\\.\\pipe\\kipivo-core-${process.pid}`
      : path.join(socketDir ?? runDir, "core.sock"));

  if (process.platform !== "win32" && fs.existsSync(socketPath)) {
    fs.rmSync(socketPath, { force: true });
  }

  const storage = new SqliteStorage({
    dbPath: path.join(stateDir, "core.db"),
    resetOnSchemaMismatch: options.resetOnSchemaMismatch ?? false,
  });
  function checkPath(candidate: string, allowOwn = true) {
    if (!outsideProfiles(stateDir, candidate, allowOwn))
      throw new ORPCError("FORBIDDEN", { message: "Protected account data" });
  }
  const fsStorage = new LocalFsStorage(path.join(stateDir, "fs"));
  fsStorage.gcOrphanedStaging();

  let ownedRunner: StdioRunnerClient | null = null;
  let runnerPort: RunnerPort;
  if (options.runner) {
    runnerPort = options.runner;
  } else if (options.runnerBinaryPath) {
    ownedRunner = new StdioRunnerClient({
      binaryPath: options.runnerBinaryPath,
      ...(options.maxConcurrency ? { maxConcurrency: options.maxConcurrency } : {}),
      stateDir: path.join(stateDir, "runner"),
    });
    try {
      await ownedRunner.start();
    } catch (err) {
      storage.close();
      throw err;
    }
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
  const harness =
    options.harness ??
    new PiHarnessAdapter({
      meter: (ctx, profile, chars) => {
        const bot = storage.getWorkspaceBot(ctx.run.workspaceId);
        if (bot) return studio.start(bot, profile, ctx.run.projectId, "run", chars);
      },
      getProviderPool: () => providerRegistry.getPoolSnapshot(),
      resolveApiKeyForProfile: (profile) => providerRegistry.resolveApiKeyForProfile(profile),
      transcriptDir: path.join(stateDir, "transcripts"),
      resolveApiKey: resolveLocalSecret,
      compileRunPrompt: (ctx) =>
        proactiveRef ? proactiveRef.compileHarnessRunPrompt(ctx) : ctx.task.prompt,
    });
  let stopped = false;
  const folders = createBotFolders(stateDir);
  const engine: KipivoCoreEngine = new KipivoCoreEngine({
    botFolders: folders,
    ...(options.approvalTtlMs ? { approvalTtlMs: options.approvalTtlMs } : {}),
    onRunClaimed(id) {
      queueMicrotask(() => {
        if (!stopped)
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

  discoverSkillsIntoRegistry(
    engine.skills,
    defaultSkillDiscoveryRoots({
      homeDir: os.homedir(),
      globalDir: path.join(stateDir, "skills"),
      ...(options.projectRootForSkills ? { projectRoot: options.projectRootForSkills } : {}),
    }),
  );

  const proactive = new ProactiveOrchestrator({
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
  const bestOfN = new BestOfNCoordinator();

  const hostId = options.hostId ?? `host_${os.hostname()}`;
  const token = randomBytes(24).toString("hex");
  const startedAt = clock.nowIso();

  let stopFn: (reason?: string) => Promise<void> = async () => {};

  const botKnowledge = new BotKnowledgeService({
    storage,
    folders,
    nowMs: clock.nowMs,
    active: (now) => botPlans.active(now),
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
    model: createBotAnswer(providerRegistry, storage, folders, engine.skills, botKnowledge, studio),
    runnerAvailable: () => Boolean(ownedRunner?.connected || options.runner),
  });
  const botPlans = new BotPlanService({
    stateDir,
    storage,
    nowMs: clock.nowMs,
    isBusy: (id, thread) => botService.isBusy(id, thread),
  });
  const botJobs = new BotJobService({
    storage,
    botService,
    engine,
    nowMs: clock.nowMs,
    active: (now) => botPlans.active(now),
    provider: (name) => providerRegistry.listWithStatus().find((p) => p.name === name),
  });
  const botAutomations = new BotAutomationService({
    storage,
    botService,
    engine,
    nowMs: clock.nowMs,
    active: (now) => botPlans.active(now),
    provider: (name) => providerRegistry.listWithStatus().find((p) => p.name === name),
    validFolder: (folder) => folders.valid(folder),
  });
  const scheduler = new RoutineScheduler({
    botKnowledge,
    botAutomations,
    botJobs,
    proactive,
    botPlans,
    intervalMs: options.routineTickIntervalMs ?? 60_000,
    nowMs: clock.nowMs,
  });
  scheduler.start();

  const osImpl = implement(coreContract);
  const botRoutes = osImpl.bots.use(({ next }) => withBotErrors(next));
  const comparisons = new BotConsultations(storage, studio, providerRegistry, folders);
  const chatRequests = new BotChatRequests(botService);
  const botMcp = new BotMcpService({
    storage,
    active: (now) => botPlans.active(now),
    nowMs: clock.nowMs,
    ...(options.mcpFetchImpl ? { fetchImpl: options.mcpFetchImpl } : {}),
  });
  const router = osImpl.router({
    botMcp: createBotMcpRouter(botMcp),
    botStudio: studioRouter(studio),
    botWorkbench: createBotWorkbenchRouter({
      storage,
      fsStorage,
      folders,
      botService,
      profiles: () => providerRegistry.listWithStatus(),
      active: () => botPlans.active(clock.nowMs()),
    }),
    botLibrary: createBotLibraryRouter({
      storage,
      botService: {
        create: (input) => botService.create(input),
        isBusy: (id, thread) => botService.isBusy(id, thread) || comparisons.busy(id),
        isBotBusy: (id) => botService.isBotBusy(id) || comparisons.busy(id),
      },
      clock,
      ids,
      skills: engine.skills,
    }),
    botKnowledge: createBotKnowledgeRouter(botKnowledge),
    botAutomations: createBotAutomationRouter(botAutomations),
    botJobs: createBotJobRouter(botJobs),
    botPlans: createBotPlanRouter(botPlans),
    bots: {
      list: botRoutes.list.handler(({ input }) => storage.bots.list(input.workspaceId)),
      create: botRoutes.create.handler(({ input }) => botService.create(input)),
      update: botRoutes.update.handler(({ input }) => botService.update(input)),
      bindFolder: botRoutes.bindFolder.handler(({ input }) => botService.bind(input)),
      access: botRoutes.access.handler(({ input }) => botService.access(input)),
      unbind: botRoutes.unbind.handler(({ input }) => botService.unbind(input)),
      remember: botRoutes.remember.handler(({ input }) => botService.remember(input)),
      threads: botRoutes.threads.handler(({ input }) =>
        storage.bots.threads(botService.resolve(input)),
      ),
      history: botRoutes.history.handler(({ input }) => botService.history(input)),
      progress: botRoutes.progress.handler(({ input }) => {
        botService.resolve(input);
        return chatRequests.progress(input);
      }),
      stop: botRoutes.stop.handler(({ input }) => chatRequests.stop(input)),
      brief: botRoutes.brief.handler(({ input }) => {
        const bot = botService.resolve(input);
        const allowed = new Set(bot.folders.filter((f) => folders.valid(f)).map((f) => f.id));
        const observedAt = clock.nowIso();
        const since = Date.parse(input.since);
        const runs = storage
          .listRuns(bot.workspaceId)
          .filter((r) => allowed.has(r.projectId))
          .sort(
            (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.id.localeCompare(a.id),
          );
        const active = (r: (typeof runs)[number]) =>
          [
            "queued",
            "dispatching",
            "running",
            "awaiting_approval",
            "cancelling",
            "unknown",
          ].includes(r.status) || r.lastCheck?.status === "running";
        const changed = runs.filter((r) => Date.parse(r.updatedAt) >= since);
        const index = input.before ? changed.findIndex((r) => r.id === input.before) + 1 : 0;
        if (input.before && !index) throw Error("BOT_REQUEST_CONFLICT");
        const page = changed.slice(index, index + 50);
        return {
          observedAt,
          active: runs.filter(active).length,
          attention: runs.filter(
            (r) =>
              r.status === "awaiting_approval" ||
              r.status === "unknown" ||
              (Date.parse(r.updatedAt) >= since &&
                (["failed", "interrupted"].includes(r.status) || r.lastCheck?.status === "failed")),
          ).length,
          completed: changed.filter((r) => !active(r)).length,
          next: changed.length > index + page.length ? page.at(-1)!.id : null,
          changes: page.map((r) => ({
            runId: r.id,
            projectId: r.projectId,
            updatedAt: r.updatedAt,
            status: r.status,
            check: r.lastCheck?.status,
            guarded: !!r.retryBlocked,
          })),
        };
      }),
      consultPreview: botRoutes.consultPreview.handler(({ input }) => comparisons.preview(input)),
      consult: botRoutes.consult.handler(({ input }) => comparisons.compare(input)),
      stopConsult: botRoutes.stopConsult.handler(({ input }) => comparisons.stop(input)),
      ask: botRoutes.ask.handler(({ input }) => chatRequests.ask(input, true)),
      source: botRoutes.source.handler(async ({ input }) => {
        const bot = botService.resolve(input);
        const ref = storage.bots.find(bot, "id", input.turnId)?.references[input.index];
        const project = bot.folders.find((p) => p.id === ref?.projectId);
        if (!ref || !project || !folders.valid(project)) throw new Error("BOT_SOURCE_CHANGED");
        const result = await readSource(project, ref).catch(() => {
          throw new Error("BOT_SOURCE_CHANGED");
        });
        if (
          !botService.resolve(input).folders.some((p) => p.id === project.id) ||
          !folders.valid(project)
        )
          throw new Error("BOT_SOURCE_CHANGED");
        return result;
      }),
      execute: botRoutes.execute.handler(({ input }) => botService.execute(input)),
    },
    health: osImpl.health.handler(() => ({
      status: "ok" as const,
      version: DAEMON_VERSION,
      hostId,
      runnerConnected: ownedRunner ? ownedRunner.connected : Boolean(options.runner),
    })),
    hello: osImpl.hello.handler(({ input }) => ({
      protocolVersion: CLIENT_PROTOCOL_VERSION,
      minSupportedVersion: 1,
      hostId,
      coreVersion: DAEMON_VERSION,
      capabilities:
        input.clientKind === "local"
          ? [
              "task:read",
              "task:create",
              "run:cancel",
              "run:steer",
              "approval:respond",
              "merge:execute",
              "checkpoint:restore",
              "file:upload",
              "pty:read",
              "pty:write",
            ]
          : ["task:read", "task:create", "run:cancel", "run:steer", "approval:respond", "pty:read"],
    })),
    workspaces: {
      list: osImpl.workspaces.list.handler(() => storage.listWorkspaces(false)),
      create: osImpl.workspaces.create.handler(({ input }) => engine.createWorkspace(input.name)),
    },
    projects: {
      list: osImpl.projects.list.handler(
        ({ input }) =>
          storage.getWorkspaceBot(input.workspaceId)?.folders ??
          storage.listProjects(input.workspaceId),
      ),
      register: osImpl.projects.register.handler(({ input }) => {
        if (storage.getWorkspaceBot(input.workspaceId))
          throw new ORPCError("FORBIDDEN", { message: "BOT_BIND_REQUIRED" });
        checkPath(input.rootPath, false);
        return engine.registerProject(input);
      }),
    },
    tasks: {
      list: osImpl.tasks.list.handler(({ input }) => storage.listTasks(input.workspaceId)),
    },
    runs: {
      list: osImpl.runs.list.handler(({ input }) => storage.listRuns(input.workspaceId)),
      diff: osImpl.runs.diff.handler(async ({ input }) => {
        const run = storage.getRun(input.runId);
        const bot = run && storage.getWorkspaceBot(run.workspaceId);
        if (bot && !bot.folders.some((p) => p.id === run?.projectId && folders.valid(p)))
          throw new ORPCError("FORBIDDEN");
        const project = run && storage.getProject(run.projectId);
        if (run && project?.kind === "git" && run.worktreePath && run.baseSha) {
          try {
            return await reviewRun(run, project.rootPath);
          } catch {
            /* No fallback to the user's checkout. */
          }
        }
        return { runId: input.runId, diff: "", source: "unavailable" as const };
      }),
    },
    approvals: {
      preview: osImpl.approvals.preview.handler(({ input }) =>
        engine.previewApproval(input.workspaceId, input.id, input.digest),
      ),
      list: osImpl.approvals.list.handler(({ input }) => storage.listApprovals(input.workspaceId)),
    },
    checkpoints: {
      list: osImpl.checkpoints.list.handler(({ input }) =>
        storage.listCheckpoints(input.workspaceId),
      ),
    },
    reviews: {
      list: osImpl.reviews.list.handler(({ input }) => storage.listReviewComments(input.runId)),
    },
    commands: {
      execute: osImpl.commands.execute.handler(async ({ input }) => {
        // The public command endpoint has no reviewed Bot target or remote upload consent.
        if (
          (input.body.type === "run.start" || input.body.type === "run.fork") &&
          storage.bots.ownsWorkspace(input.workspaceId)
        ) {
          return {
            ok: false as const,
            commandId: input.commandId,
            code: "UNAUTHORIZED_SCOPE" as const,
            message: "Confirm the target through bots.execute",
          };
        }
        if (
          !ownedRunner?.connected &&
          !options.runner &&
          ["run.start", "run.fork", "check.run", "merge.execute"].includes(input.body.type)
        ) {
          return {
            ok: false as const,
            commandId: input.commandId,
            code: "HOST_OFFLINE" as const,
            message: "Runner unavailable. Start kipivo serve with --runner-bin <path to kipivod>.",
          };
        }
        const res = engine.executeCommand(input);
        if (res.ok) {
          await engine.flushOutbox();
        }
        return res;
      }),
    },
    events: {
      list: osImpl.events.list.handler(({ input }) =>
        storage.listWorkspaceEventsAfter(input.workspaceId, input.afterSeq, input.limit),
      ),
    },
    search: {
      query: osImpl.search.query.handler(({ input }) =>
        storage.searchWorkspace(input.workspaceId, input.query, input.limit),
      ),
    },
    skills: {
      list: osImpl.skills.list.handler(() => engine.skills.listSummaries()),
    },
    pty: {
      snapshot: osImpl.pty.snapshot.handler(({ input }) =>
        engine.getLatestPtySnapshot(input.ptyId),
      ),
    },
    backup: {
      create: osImpl.backup.create.handler(async ({ input }) => {
        const outputDir = input?.outputDir ?? path.join(stateDir, "backups");
        checkPath(outputDir);
        const result = await createOnlineBackup(storage, {
          outputDir,
          hostId,
          nowIso: clock.nowIso,
        });
        return {
          backupPath: result.backupPath,
          manifestPath: result.manifestPath,
          createdAt: result.manifest.createdAt,
          hostId: result.manifest.hostId,
          schemaEpoch: result.manifest.schemaEpoch,
          schemaHash: result.manifest.schemaHash,
          pagesCopied: result.manifest.pagesCopied,
          dbByteSize: result.manifest.dbByteSize,
          dbSha256: result.manifest.dbSha256,
        };
      }),
      verify: osImpl.backup.verify.handler(({ input }) => {
        checkPath(input.backupDbPath);
        return verifyBackupSnapshot(input.backupDbPath);
      }),
      exportWorkspace: osImpl.backup.exportWorkspace.handler(({ input }) => {
        const bundle = exportWorkspaceBundle(storage, fsStorage, {
          workspaceId: input.workspaceId,
          sourceHostId: hostId,
          ...(input.includeArtifactBlobs !== undefined
            ? { includeArtifactBlobs: input.includeArtifactBlobs }
            : {}),
          nowIso: clock.nowIso,
        });
        const stamp = clock.nowIso().replaceAll(":", "-").replaceAll(".", "-");
        const outputPath =
          input.outputPath ??
          path.join(stateDir, "exports", `${input.workspaceId}-${stamp}.kipivo-export.json`);
        checkPath(outputPath);
        const written = writeWorkspaceExportFile(bundle, outputPath);
        return {
          exportPath: written.exportPath,
          workspaceId: input.workspaceId,
          sha256: written.sha256,
          byteSize: written.byteSize,
          counts: written.counts,
        };
      }),
      importWorkspace: osImpl.backup.importWorkspace.handler(({ input }) => {
        checkPath(input.inputPath);
        const bundle = readWorkspaceExportFile(input.inputPath);
        for (const p of bundle.projects)
          checkPath(
            input.projectPathMap?.[p.id] ?? input.projectPathMap?.[p.rootPath] ?? p.rootPath,
            false,
          );
        return importWorkspaceBundle(storage, fsStorage, bundle, {
          targetHostId: hostId,
          ...(input.projectPathMap ? { projectPathMap: input.projectPathMap } : {}),
          ...(input.targetWorkspaceId ? { targetWorkspaceId: input.targetWorkspaceId } : {}),
          nowIso: clock.nowIso,
        });
      }),
    },
    diagnostics: {
      export: osImpl.diagnostics.export.handler(({ input }) => {
        const bundle = createDiagnosticBundle(storage, {
          hostId,
          ...(input?.maxEventsPerWorkspace !== undefined
            ? { maxEventsPerWorkspace: input.maxEventsPerWorkspace }
            : {}),
          nowIso: clock.nowIso,
        });
        const stamp = clock.nowIso().replaceAll(":", "-").replaceAll(".", "-");
        const outputPath =
          input?.outputPath ?? path.join(stateDir, "diagnostics", `diagnostics-${stamp}.json`);
        checkPath(outputPath);
        const written = writeDiagnosticBundleFile(bundle, outputPath);
        return {
          bundlePath: written.bundlePath,
          sha256: written.sha256,
          byteSize: written.byteSize,
          redactionCount: written.redactionCount,
          workspaceCount: bundle.workspaces.length,
        };
      }),
    },
    goals: {
      list: osImpl.goals.list.handler(({ input }) => proactive.listGoals(input.workspaceId)),
      create: osImpl.goals.create.handler(({ input }) => proactive.createGoal(input)),
      addTask: osImpl.goals.addTask.handler(({ input }) => proactive.addGoalTask(input)),
      recordProgress: osImpl.goals.recordProgress.handler(({ input }) =>
        proactive.recordGoalProgress(input),
      ),
    },
    memory: {
      list: osImpl.memory.list.handler(({ input }) => proactive.listMemory(input.workspaceId)),
      record: osImpl.memory.record.handler(({ input }) => proactive.recordMemory(input)),
      resolveConflict: osImpl.memory.resolveConflict.handler(({ input }) =>
        proactive.resolveMemoryConflict(input),
      ),
    },
    routines: {
      list: osImpl.routines.list.handler(({ input }) => proactive.listRoutines(input.workspaceId)),
      create: osImpl.routines.create.handler(({ input }) => proactive.createRoutine(input)),
    },
    mcp: {
      list: osImpl.mcp.list.handler(() => ({
        servers: mcpRuntime.listServers().map((s) => ({
          serverId: s.serverId,
          transport: s.transport,
          endpoint: s.endpoint,
          ...(s.readOnlyByDefault !== undefined ? { readOnlyByDefault: s.readOnlyByDefault } : {}),
        })),
        tools: mcpRuntime.listTools(),
      })),
      register: osImpl.mcp.register.handler(async ({ input }) => {
        if (
          input.transport !== "http_sse" ||
          input.args ||
          !BotMcpEndpointSchema.safeParse(input.endpoint).success
        )
          throw new ORPCError("BAD_REQUEST");
        mcpRuntime.registerServer({
          serverId: input.serverId,
          transport: input.transport,
          endpoint: input.endpoint,

          ...(input.readOnlyByDefault !== undefined
            ? { readOnlyByDefault: input.readOnlyByDefault }
            : {}),
        });
        let discoveredToolCount = 0;
        if (input.discover) {
          const tools = await mcpRuntime.discoverTools(input.serverId);
          discoveredToolCount = tools.length;
        }
        return { serverId: input.serverId, discoveredToolCount };
      }),
      remove: osImpl.mcp.remove.handler(({ input }) => ({
        ok: true as const,
        removed: mcpRuntime.removeServer(input.serverId),
      })),
    },
    evolution: {
      bestOfN: osImpl.evolution.bestOfN.handler(({ input }) => {
        const plans = bestOfN.planCandidates({
          parentRunId: input.parentRunId,
          baseSha: input.baseSha,
          count: input.count,
          ...(input.modelProfiles ? { modelProfiles: input.modelProfiles } : {}),
        });
        if (!input.candidates || input.candidates.length === 0) {
          return {
            plans,
            winnerCandidateId: null,
            winnerCheckScore: null,
            disqualifiedCount: 0,
            promotionSummary: `Planned ${plans.length} isolated worktree candidates from ${input.baseSha.slice(0, 8)}`,
          };
        }
        const evaluation = bestOfN.evaluateCandidates(input.baseSha, input.candidates);
        return {
          plans,
          winnerCandidateId: evaluation.winner?.candidateId ?? null,
          winnerCheckScore: evaluation.winner?.checkScore ?? null,
          disqualifiedCount: evaluation.disqualified.length,
          promotionSummary: evaluation.promotionSummary,
        };
      }),
    },
    providers: {
      availableModels: osImpl.providers.availableModels.handler(({ input }) =>
        providerRegistry.availableModels(input, options.mcpFetchImpl),
      ),
      addModel: osImpl.providers.addModel.handler(({ input }) => providerRegistry.addModel(input)),
      list: osImpl.providers.list.handler(() =>
        providerRegistry.listWithStatus().map((p) => ({ ...p, modelRevision: profileIdentity(p) })),
      ),
      save: osImpl.providers.save.handler(({ input }) => ({
        ok: true as const,
        count: providerRegistry.saveProfiles(
          input.profiles.map((p) => ({
            name: p.name,
            provider: p.provider,
            modelId: p.modelId,
            ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
            ...(p.secretKeyName ? { secretKeyName: p.secretKeyName } : {}),
            ...(p.priority !== undefined ? { priority: p.priority } : {}),
          })),
        ),
      })),
      test: osImpl.providers.test.handler(({ input }) =>
        providerRegistry.testProfile(input.profileName, options.mcpFetchImpl),
      ),
    },
    daemon: {
      shutdown: osImpl.daemon.shutdown.handler(({ input }) => {
        setImmediate(() => {
          void stopFn(input?.reason ?? "rpc shutdown");
        });
        return { ok: true as const };
      }),
    },
  });

  const rpcHandler = new RPCHandler(router);

  const server = http.createServer(async (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader !== `Bearer ${token}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    const reqUrl = new URL(req.url ?? "/", "http://kipivo.local");
    if (req.method === "POST" && reqUrl.pathname === "/v1/bot-browser/authorize") {
      let ok = false;
      try {
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 2048) throw new Error("Invalid request");
        }
        const { userId, botId, action } = JSON.parse(body);
        const bot = storage.bots.list().find((b) => b.id === botId);
        ok =
          botPlans.desktopActive() &&
          typeof userId === "string" &&
          !!userId.trim() &&
          path.basename(path.dirname(stateDir)) === "users" &&
          path.basename(stateDir) === hash.sha256Hex(userId) &&
          !!bot &&
          !bot.disabled &&
          [
            "open",
            "read",
            "screenshot",
            "click",
            "fill",
            "pause",
            "takeover",
            "resume",
            "close",
            "clear",
          ].includes(action) &&
          new PolicyEngine().evaluate({
            bot: true,
            runId: botId,
            actionKind: "browser." + action,
            arguments: {},
          }).effect === "require_approval";
      } catch {
        /* Invalid or incomplete requests are denied. */
      }
      res.writeHead(ok ? 200 : 403, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok }));
      return;
    }
    if (req.method === "GET" && reqUrl.pathname === "/events/stream") {
      const workspaceId = reqUrl.searchParams.get("workspaceId");
      if (!workspaceId) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Missing workspaceId query parameter" }));
        return;
      }
      const afterSeqRaw = Number.parseInt(reqUrl.searchParams.get("afterSeq") ?? "0", 10);
      const afterSeq = Number.isFinite(afterSeqRaw) && afterSeqRaw >= 0 ? afterSeqRaw : 0;
      const runIdFilter = reqUrl.searchParams.get("runId")?.trim() || null;

      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(`: connected workspace=${workspaceId}\n\n`);

      // Paginated backlog catch-up so clients resuming after >200 events never drop history
      let cursor = afterSeq;
      let replayed = 0;

      while (!res.writableEnded) {
        const pageSize = 200;
        const batch = storage.listWorkspaceEventsAfter(workspaceId, cursor, pageSize);
        if (batch.length === 0) break;
        for (const ev of batch) {
          res.write(
            `id: ${ev.workspaceSeq}\nevent: workspace_event\ndata: ${JSON.stringify(ev)}\n\n`,
          );
          cursor = ev.workspaceSeq;
          replayed += 1;
        }
        if (batch.length < pageSize) break;
      }
      if (!res.writableEnded) {
        res.write(
          `event: sync_ready\ndata: ${JSON.stringify({ workspaceId, lastSeq: cursor, replayed })}\n\n`,
        );
      }

      const offEvent = engine.onWorkspaceEvent((ev) => {
        if (ev.workspaceId !== workspaceId || ev.workspaceSeq <= cursor || res.writableEnded) {
          return;
        }
        cursor = ev.workspaceSeq;
        res.write(
          `id: ${ev.workspaceSeq}\nevent: workspace_event\ndata: ${JSON.stringify(ev)}\n\n`,
        );
      });
      const offChunk = engine.onStreamChunk((chunk) => {
        if (chunk.workspaceId !== workspaceId || res.writableEnded) return;
        if (runIdFilter && chunk.runId !== runIdFilter) return;
        res.write(`event: stream_chunk\ndata: ${JSON.stringify(chunk)}\n\n`);
      });

      const cleanup = () => {
        offEvent();
        offChunk();
      };
      req.once("close", cleanup);
      res.once("close", cleanup);
      return;
    }

    const handled = await rpcHandler.handle(req, res, { prefix: "/rpc" });
    if (!handled.matched) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not Found" }));
    }
  });

  await engine.requestReconcileForActiveRuns();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      if (process.platform !== "win32") {
        fs.chmodSync(socketPath, 0o600);
      }
      resolve();
    });
  });

  const info: DaemonRuntimeInfo = {
    pid: process.pid,
    hostId,
    socketPath,
    token,
    version: DAEMON_VERSION,
    startedAt,
  };

  const infoPath = path.join(runDir, "core.json");
  fs.writeFileSync(infoPath, JSON.stringify(info, null, 2), { mode: 0o600 });

  stopFn = async (reason = "explicit stop") => {
    if (stopped) return;
    stopped = true;
    scheduler.stop();
    await comparisons.close();
    botKnowledge.close();
    botAutomations.close();
    botJobs.close();
    botMcp.close();
    mcpRuntime.stop();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    engine.dispose();
    if (ownedRunner) await ownedRunner.shutdown(reason);
    storage.close();
    fs.rmSync(infoPath, { force: true });
    if (socketDir) fs.rmSync(socketDir, { recursive: true, force: true });
    if (process.platform !== "win32") {
      fs.rmSync(socketPath, { force: true });
    }
  };

  return {
    info,
    engine,
    proactive,
    mcpRuntime,
    scheduler,
    storage,
    fsStorage,
    stop: stopFn,
  };
}

function createNoopRunnerPort(): RunnerPort {
  return {
    async send() {},
    onMessage() {
      return () => {};
    },
  };
}
