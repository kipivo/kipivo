import type { DaemonServices } from "./daemon-services.js";
import { createBotRouter } from "../bot/bot-router.js";
import { createBotMcpRouter } from "../bot/bot-mcp.js";
import { BotMcpEndpointSchema } from "@kipivo/protocol/domain";
import { createBotWorkbenchRouter } from "../bot/bot-workbench.js";
import { outsideProfiles } from "../bot/bot-folders.js";
import { studioRouter } from "../bot/bot-studio.js";
import { createBotLibraryRouter } from "../bot/bot-library.js";
import { createBotAutomationRouter } from "../bot/bot-automations.js";
import { createBotKnowledgeRouter } from "../bot/bot-knowledge.js";
import { createBotJobRouter } from "../bot/bot-jobs.js";
import { createBotPlanRouter } from "../bot/bot-plans.js";
import { reviewRun } from "../shared/review.js";
import path from "node:path";
import { coreContract } from "@kipivo/contract/core";
import { CLIENT_PROTOCOL_VERSION } from "@kipivo/protocol/client";
import {
  createDiagnosticBundle,
  createOnlineBackup,
  exportWorkspaceBundle,
  importWorkspaceBundle,
  readWorkspaceExportFile,
  verifyBackupSnapshot,
  writeDiagnosticBundleFile,
  writeWorkspaceExportFile,
} from "@kipivo/storage";
import { implement, ORPCError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/node";
import { profileIdentity } from "../adapters/provider-config.js";

export function createRpcHandler(
  services: DaemonServices,
  runtime: {
    stateDir: string;
    hostId: string;
    version: string;
    fetchImpl?: typeof fetch;
    stop: (reason: string) => Promise<void>;
  },
) {
  const {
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
    botMcp,
    runnerConnected,
  } = services;
  const { stateDir, hostId, version, fetchImpl, stop } = runtime;
  function checkPath(candidate: string, allowOwn = true) {
    if (!outsideProfiles(stateDir, candidate, allowOwn))
      throw new ORPCError("FORBIDDEN", { message: "Protected account data" });
  }
  const osImpl = implement(coreContract);
  const router = osImpl.router({
    assistant: assistant.router(),
    botMcp: createBotMcpRouter(botMcp),
    botStudio: studioRouter(studio),
    botWorkbench: createBotWorkbenchRouter(
      {
        storage,
        fsStorage,
        folders,
        botService,
        profiles: () => providerRegistry.listWithStatus(),
        active: () => botPlans.active(clock.nowMs()),
      },
      services.workbenchRequests,
    ),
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
    bots: createBotRouter({ storage, botService, clock, folders, comparisons, chatRequests }),
    health: osImpl.health.handler(() => ({
      status: "ok" as const,
      version,
      hostId,
      runnerConnected: runnerConnected(),
    })),
    hello: osImpl.hello.handler(({ input }) => ({
      protocolVersion: CLIENT_PROTOCOL_VERSION,
      minSupportedVersion: 1,
      hostId,
      coreVersion: version,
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
      list: osImpl.workspaces.list.handler(() => storage.workspaces.list({ includeBots: false })),
      create: osImpl.workspaces.create.handler(({ input }) => engine.createWorkspace(input.name)),
    },
    projects: {
      list: osImpl.projects.list.handler(
        ({ input }) =>
          storage.bots.forWorkspace(input.workspaceId)?.folders ??
          storage.projects.list(input.workspaceId),
      ),
      register: osImpl.projects.register.handler(({ input }) => {
        if (storage.bots.forWorkspace(input.workspaceId))
          throw new ORPCError("FORBIDDEN", { message: "BOT_BIND_REQUIRED" });
        checkPath(input.rootPath, false);
        return engine.registerProject(input);
      }),
    },
    tasks: {
      list: osImpl.tasks.list.handler(({ input }) => storage.tasks.list(input.workspaceId)),
    },
    runs: {
      list: osImpl.runs.list.handler(({ input }) => storage.runs.list(input.workspaceId)),
      diff: osImpl.runs.diff.handler(async ({ input }) => {
        const run = storage.runs.get(input.runId);
        const bot = run && storage.bots.forWorkspace(run.workspaceId);
        if (bot && !bot.folders.some((p) => p.id === run?.projectId && folders.valid(p)))
          throw new ORPCError("FORBIDDEN");
        const project = run && storage.projects.get(run.projectId);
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
      list: osImpl.approvals.list.handler(({ input }) => storage.approvals.list(input.workspaceId)),
    },
    checkpoints: {
      list: osImpl.checkpoints.list.handler(({ input }) =>
        storage.checkpoints.list(input.workspaceId),
      ),
    },
    reviews: {
      list: osImpl.reviews.list.handler(({ input }) => storage.reviews.list(input.runId)),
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
          !runnerConnected() &&
          (input.body.type.startsWith("pty.") ||
            ["run.start", "run.fork", "check.run", "merge.execute", "checkpoint.restore"].includes(
              input.body.type,
            ))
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
        storage.events.listAfter({
          workspaceId: input.workspaceId,
          afterSeq: input.afterSeq,
          limit: input.limit,
        }),
      ),
    },
    search: {
      query: osImpl.search.query.handler(({ input }) =>
        storage.search.query({
          workspaceId: input.workspaceId,
          query: input.query,
          limit: input.limit,
        }),
      ),
    },
    skills: {
      list: osImpl.skills.list.handler(() => engine.skills.listSummaries()),
    },
    pty: {
      list: osImpl.pty.list.handler(({ input }) =>
        storage.ptys.listProjectTerminals({
          workspaceId: input.workspaceId,
          projectId: input.projectId,
        }),
      ),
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
        return importWorkspaceBundle({ storage, fsStorage }, bundle, {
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
        providerRegistry.availableModels(input, fetchImpl),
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
        providerRegistry.testProfile(input.profileName, fetchImpl),
      ),
    },
    daemon: {
      shutdown: osImpl.daemon.shutdown.handler(({ input }) => {
        setImmediate(() => {
          void stop(input?.reason ?? "rpc shutdown");
        });
        return { ok: true as const };
      }),
    },
  });

  return new RPCHandler(router);
}
