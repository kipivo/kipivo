import type { DaemonServices } from "./daemon-services.js";
import { outsideProfiles } from "../bot/bot-folders.js";
import { CLIENT_PROTOCOL_VERSION } from "@kipivo/protocol/client";
import { ORPCError } from "@orpc/server";
import { createRpcContract, type RpcRuntime } from "./rpc-contract.js";
import { botRoutes } from "./rpc-bots.js";
import { workspaceRoutes } from "./rpc-workspace.js";
import { backupRoutes } from "./rpc-backup.js";
import { proactiveRoutes, mcpRoutes, evolutionRoutes, providerRoutes } from "./rpc-extensions.js";
import { RPCHandler } from "@orpc/server/node";
export function createRpcHandler(services: DaemonServices, runtime: RpcRuntime) {
  const { runnerConnected } = services;
  const { stateDir, hostId, version, fetchImpl, stop } = runtime;
  function checkPath(candidate: string, allowOwn = true) {
    if (!outsideProfiles(stateDir, candidate, allowOwn))
      throw new ORPCError("FORBIDDEN", { message: "Protected account data" });
  }
  const api = createRpcContract();
  const router = api.router({
    ...botRoutes(services),
    ...workspaceRoutes(api, services, checkPath),
    ...backupRoutes(api, services, { stateDir, hostId, checkPath }),
    ...proactiveRoutes(api, services),
    ...mcpRoutes(api, services),
    ...evolutionRoutes(api, services),
    ...providerRoutes(api, services, fetchImpl),
    health: api.health.handler(() => ({
      status: "ok" as const,
      version,
      hostId,
      runnerConnected: runnerConnected(),
    })),
    hello: api.hello.handler(({ input }) => ({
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
    daemon: {
      shutdown: api.daemon.shutdown.handler(({ input }) => {
        setImmediate(() => {
          void stop(input?.reason ?? "rpc shutdown");
        });
        return { ok: true as const };
      }),
    },
  });

  return new RPCHandler(router);
}
