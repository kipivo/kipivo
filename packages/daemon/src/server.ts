import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { coreContract } from "@kipivo/contract/core";
import {
  BestOfNCoordinator,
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
import { implement } from "@orpc/server";
import { RPCHandler } from "@orpc/server/node";
import { McpClientRuntime } from "./mcp-client.js";
import { PiHarnessAdapter } from "./pi-harness.js";
import {
  ProactiveOrchestrator,
  type DecisionProvider,
  type NotificationPolicyConfig,
} from "./proactive.js";
import { ProviderRegistry } from "./provider-config.js";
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

  const socketPath =
    options.socketPath ??
    (process.platform === "win32"
      ? `\\\\.\\pipe\\kipivo-core-${process.pid}`
      : path.join(runDir, "core.sock"));

  if (process.platform !== "win32" && fs.existsSync(socketPath)) {
    fs.rmSync(socketPath, { force: true });
  }

  const storage = new SqliteStorage({
    dbPath: path.join(stateDir, "core.db"),
    resetOnSchemaMismatch: options.resetOnSchemaMismatch ?? true,
  });
  const fsStorage = new LocalFsStorage(path.join(stateDir, "fs"));
  fsStorage.gcOrphanedStaging();

  let ownedRunner: StdioRunnerClient | null = null;
  let runnerPort: RunnerPort;
  if (options.runner) {
    runnerPort = options.runner;
  } else if (options.runnerBinaryPath) {
    ownedRunner = new StdioRunnerClient({
      binaryPath: options.runnerBinaryPath,
      stateDir: path.join(stateDir, "runner"),
    });
    await ownedRunner.start();
    runnerPort = ownedRunner;
  } else {
    runnerPort = createNoopRunnerPort();
  }

  const clock: ClockPort = {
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
  const harness =
    options.harness ??
    new PiHarnessAdapter({
      getProviderPool: () => providerRegistry.getPoolSnapshot(),
      resolveApiKeyForProfile: (profile) => providerRegistry.resolveApiKeyForProfile(profile),
      transcriptDir: path.join(stateDir, "transcripts"),
      resolveApiKey: resolveLocalSecret,
      compileRunPrompt: (ctx) =>
        proactiveRef ? proactiveRef.compileHarnessRunPrompt(ctx) : ctx.task.prompt,
    });
  const engine = new KipivoCoreEngine({
    storage,
    runner: runnerPort,
    clock,
    ids,
    hash,
    harness,
  });

  // Forward live `run.steered` workspace events directly into active PiHarnessAdapter sessions
  engine.onWorkspaceEvent((ev) => {
    if (ev.kind === "run.steered" && harness instanceof PiHarnessAdapter) {
      const payload = ev.payload as {
        runId?: string;
        message?: string;
        mode?: "queue" | "interrupt";
      };
      if (payload.runId && payload.message) {
        harness.steerRun(payload.runId, payload.message, payload.mode ?? "queue");
      }
    }
  });

  discoverSkillsIntoRegistry(
    engine.skills,
    defaultSkillDiscoveryRoots({
      homeDir: os.homedir(),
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
  const scheduler = new RoutineScheduler({
    proactive,
    intervalMs: options.routineTickIntervalMs ?? 60_000,
    nowMs: clock.nowMs,
  });
  scheduler.start();

  const bestOfN = new BestOfNCoordinator();

  const hostId = options.hostId ?? `host_${os.hostname()}`;
  const token = randomBytes(24).toString("hex");
  const startedAt = clock.nowIso();

  let stopFn: (reason?: string) => Promise<void> = async () => {};

  const osImpl = implement(coreContract);
  const router = osImpl.router({
    health: osImpl.health.handler(() => ({
      status: "ok" as const,
      version: DAEMON_VERSION,
      hostId,
      runnerConnected: ownedRunner ? ownedRunner.connected : true,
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
      list: osImpl.workspaces.list.handler(() => storage.listWorkspaces()),
      create: osImpl.workspaces.create.handler(({ input }) => engine.createWorkspace(input.name)),
    },
    projects: {
      list: osImpl.projects.list.handler(({ input }) => storage.listProjects(input.workspaceId)),
      register: osImpl.projects.register.handler(({ input }) => engine.registerProject(input)),
    },
    tasks: {
      list: osImpl.tasks.list.handler(({ input }) => storage.listTasks(input.workspaceId)),
    },
    runs: {
      list: osImpl.runs.list.handler(({ input }) => storage.listRuns(input.workspaceId)),
      diff: osImpl.runs.diff.handler(({ input }) => {
        const run = storage.getRun(input.runId);
        if (!run) {
          return { runId: input.runId, diff: "", source: "unavailable" as const };
        }
        const project = storage.getProject(run.projectId);
        const worktreeDir = run.executionId
          ? path.join(stateDir, "runner", "worktrees", run.executionId)
          : null;
        const targetDir =
          worktreeDir && fs.existsSync(worktreeDir)
            ? worktreeDir
            : project && fs.existsSync(project.rootPath)
              ? project.rootPath
              : null;
        if (!targetDir) {
          return { runId: input.runId, diff: "", source: "unavailable" as const };
        }
        const source =
          worktreeDir && targetDir === worktreeDir
            ? ("worktree" as const)
            : ("project_root" as const);
        try {
          const baseRef = input.baseRef ?? run.baseSha ?? "HEAD";
          const diff = execFileSync("git", ["diff", baseRef], {
            cwd: targetDir,
            encoding: "utf8",
            maxBuffer: 4 * 1024 * 1024,
          });
          return { runId: input.runId, diff, source };
        } catch {
          return { runId: input.runId, diff: "", source: "unavailable" as const };
        }
      }),
      execute: osImpl.runs.execute.handler(async ({ input }) => {
        const result = await engine.executeHarnessRun(input.runId);
        const updated = storage.getRun(input.runId);
        return {
          runId: input.runId,
          status: updated?.status ?? "completed",
          summary: result.summary,
          ...(result.resolvedProfileName
            ? { resolvedProfileName: result.resolvedProfileName }
            : {}),
          ...(result.resolvedProvider ? { resolvedProvider: result.resolvedProvider } : {}),
          ...(result.resolvedModelId ? { resolvedModelId: result.resolvedModelId } : {}),
        };
      }),
    },
    approvals: {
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
      verify: osImpl.backup.verify.handler(({ input }) => verifyBackupSnapshot(input.backupDbPath)),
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
        const bundle = readWorkspaceExportFile(input.inputPath);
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
        mcpRuntime.registerServer({
          serverId: input.serverId,
          transport: input.transport,
          endpoint: input.endpoint,
          ...(input.args ? { args: input.args } : {}),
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
      list: osImpl.providers.list.handler(() => providerRegistry.listWithStatus()),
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
      const maxReplay = 2000;
      while (replayed < maxReplay && !res.writableEnded) {
        const pageSize = Math.min(200, maxReplay - replayed);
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
        if (runIdFilter && chunk.runId && chunk.runId !== runIdFilter) return;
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

  await engine.requestReconcileForActiveRuns();

  let stopped = false;
  stopFn = async (reason = "explicit stop") => {
    if (stopped) return;
    stopped = true;
    scheduler.stop();
    mcpRuntime.stop();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    if (ownedRunner) {
      await ownedRunner.shutdown(reason);
    }
    engine.dispose();
    storage.close();
    fs.rmSync(infoPath, { force: true });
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
