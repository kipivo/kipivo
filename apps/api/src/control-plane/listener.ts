import type { Hono } from "hono";
import { ORPCError } from "@orpc/server";
import { maxFileBytes, maxVoiceBytes } from "@kipivo/protocol";
import { authPath } from "../auth/auth";
import { log, logRoute, logScope, observeRequest, writeLog } from "../observability";
import type { RunnerGateway } from "../runners/runner-gateway";
import { authenticateRunner } from "../runners/runner-tokens";
import type { ServerOptions } from "./options";
import { clientAddress } from "./rate-limit";
import type { ControlPlaneServices } from "./services";

export function serveHttp(
  app: Hono,
  options: ServerOptions,
  gateway: RunnerGateway,
  telemetry: ControlPlaneServices["telemetry"],
) {
  const { db } = options;
  return Bun.serve({
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port ?? 0,
    maxRequestBodySize: options.storage
      ? Math.max(maxVoiceBytes, options.storage.limit ?? maxFileBytes)
      : maxVoiceBytes,
    websocket: gateway.websocket,
    fetch(request, server) {
      return observeRequest(
        (record) => {
          (options.log ?? writeLog)(record);
          telemetry.record(record);
        },
        async () => {
          const path = new URL(request.url).pathname;
          const response = await (async () => {
            if (path === "/ws/runner") {
              logRoute("/ws/runner");
              try {
                const runner = await authenticateRunner(db, request.headers);
                logScope(runner.workspaceId);
                if (server.upgrade(request, { data: gateway.data(runner.id) })) return;
                return new Response("WebSocket upgrade required", { status: 426 });
              } catch (error) {
                if (error instanceof ORPCError) {
                  logRoute("/ws/runner", error.code);
                  return new Response(null, { status: error.status });
                }
                log("error", "runner_authentication_failed");
                return new Response("Internal server error", { status: 500 });
              }
            }
            if (
              path === "/sse" ||
              path.endsWith("/export") ||
              path.endsWith("/usage.csv") ||
              path.endsWith("/redeem")
            )
              server.timeout(request, 0);
            if (
              path.startsWith(`${authPath}/`) ||
              path.startsWith("/rpc/") ||
              path.startsWith("/api/workspace-exports/")
            ) {
              const headers = new Headers(request.headers);
              headers.set(
                "x-kipivo-client-ip",
                clientAddress(
                  request,
                  server.requestIP(request)?.address,
                  options.trustProxy ?? false,
                ),
              );
              return app.fetch(new Request(request, { headers }));
            }
            return app.fetch(request);
          })();
          if (!response) return;
          const headers = new Headers(response.headers);
          headers.set("X-Content-Type-Options", "nosniff");
          if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "no-referrer");
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        },
        request.headers.get("traceparent"),
      );
    },
  });
}
