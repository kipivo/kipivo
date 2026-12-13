import type { DaemonServices } from "./daemon-services.js";
import type { RpcContract } from "./rpc-contract.js";
import { BotMcpEndpointSchema } from "@kipivo/protocol/domain";
import { profileIdentity } from "../adapters/provider-config.js";
import { ORPCError } from "@orpc/server";
export function proactiveRoutes(
  api: RpcContract,
  { proactive }: Pick<DaemonServices, "proactive">,
) {
  return {
    goals: {
      list: api.goals.list.handler(({ input }) => proactive.listGoals(input.workspaceId)),
      create: api.goals.create.handler(({ input }) => proactive.createGoal(input)),
      addTask: api.goals.addTask.handler(({ input }) => proactive.addGoalTask(input)),
      recordProgress: api.goals.recordProgress.handler(({ input }) =>
        proactive.recordGoalProgress(input),
      ),
    },
    memory: {
      list: api.memory.list.handler(({ input }) => proactive.listMemory(input.workspaceId)),
      record: api.memory.record.handler(({ input }) => proactive.recordMemory(input)),
      resolveConflict: api.memory.resolveConflict.handler(({ input }) =>
        proactive.resolveMemoryConflict(input),
      ),
    },
    routines: {
      list: api.routines.list.handler(({ input }) => proactive.listRoutines(input.workspaceId)),
      create: api.routines.create.handler(({ input }) => proactive.createRoutine(input)),
    },
  };
}
export function mcpRoutes(api: RpcContract, { mcpRuntime }: Pick<DaemonServices, "mcpRuntime">) {
  return {
    mcp: {
      list: api.mcp.list.handler(() => ({
        servers: mcpRuntime.listServers().map((s) => ({
          serverId: s.serverId,
          transport: s.transport,
          endpoint: s.endpoint,
          ...(s.readOnlyByDefault !== undefined ? { readOnlyByDefault: s.readOnlyByDefault } : {}),
        })),
        tools: mcpRuntime.listTools(),
      })),
      register: api.mcp.register.handler(async ({ input }) => {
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
      remove: api.mcp.remove.handler(({ input }) => ({
        ok: true as const,
        removed: mcpRuntime.removeServer(input.serverId),
      })),
    },
  };
}
export function evolutionRoutes(api: RpcContract, { bestOfN }: Pick<DaemonServices, "bestOfN">) {
  return {
    evolution: {
      bestOfN: api.evolution.bestOfN.handler(({ input }) => {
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
  };
}
export function providerRoutes(
  api: RpcContract,
  { providerRegistry, storage }: Pick<DaemonServices, "providerRegistry" | "storage">,
  fetchImpl?: typeof fetch,
) {
  return {
    providers: {
      remove: api.providers.remove.handler(({ input }) =>
        providerRegistry.removeModel(input, (name) => storage.bots.usesModelProfile(name)),
      ),
      availableModels: api.providers.availableModels.handler(({ input }) =>
        providerRegistry.availableModels(input, fetchImpl),
      ),
      addModel: api.providers.addModel.handler(({ input }) => providerRegistry.addModel(input)),
      list: api.providers.list.handler(() =>
        providerRegistry.listWithStatus().map((p) => ({ ...p, modelRevision: profileIdentity(p) })),
      ),
      save: api.providers.save.handler(({ input }) => ({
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
      test: api.providers.test.handler(({ input }) =>
        providerRegistry.testProfile(input.profileName, fetchImpl),
      ),
    },
  };
}
