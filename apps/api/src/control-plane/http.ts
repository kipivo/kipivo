import { clientDiagnostic } from "../telemetry/transport";
import { mountOps } from "../ops/routes";
import { usageCsv } from "../usage/summary";
import { usagePeriod, id } from "@kipivo/protocol";
import { rejectFrozenCredential } from "../auth/frozen";
import { mountWorkspaceExports } from "../productivity/workspace-export";
import { maxFileBytes, maxVoiceBytes } from "@kipivo/protocol";
import { mountTranscription } from "../agent/transcription";
import { ORPCError } from "@orpc/server";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { routePath } from "hono/route";
import { authPath, handleAuthRequest } from "../auth/auth";
import { mountNativeAuth } from "../auth/desktop-auth";
import { mountDevicePage } from "../auth/device-page";
import { sessionStillActive } from "../auth/sessions";
import { mountMcp } from "../mcp-server/routes";
import { dependenciesReady } from "../health";
import {
  audit,
  log,
  logScope,
  logRoute,
  observeRequest,
  safeError,
  writeLog,
} from "../observability";
import type { Realtime } from "../realtime";
import { authenticateSession, authenticateUser } from "../rpc";
import type { RunnerGateway } from "../runners/runner-gateway";
import { createApprovalPush } from "../push";
import { mountTerminalHooks } from "../runners/terminal-hooks";
import { lockRunner } from "../runners/runner-messages";
import { runnerTokens } from "../db/schema";
import { authenticateRunner } from "../runners/runner-tokens";
import { authorizedTopics, authorizeTopic, sseStream } from "../sse";
import { mountFiles } from "../storage/routes";
import { clientAddress, limitedAuthPaths, limitResponse, rpcReads } from "./rate-limit";
import type { ServerOptions } from "./options";
import type { ControlPlaneServices } from "./services";

export function mountMiddleware(app: Hono, options: ServerOptions) {
  app.onError((error, c) => {
    if (error instanceof ORPCError) {
      logRoute(routePath(c, -1), error.code);
      return c.json(
        { error: error.code },
        error.status as 400 | 401 | 403 | 404 | 409 | 410 | 413 | 415 | 502 | 503,
      );
    }
    logRoute(routePath(c, -1), "INTERNAL_SERVER_ERROR");
    log("error", "request_failed", {
      method: c.req.method,
      path: routePath(c, -1),
      ...safeError(error),
    });
    return c.json({ error: "INTERNAL_SERVER_ERROR" }, 500);
  });
  const defaultBodyLimit = bodyLimit({ maxSize: 1024 * 1024 });
  app.use("*", async (c, next) => {
    await next();
    logRoute(routePath(c, -1));
  });
  app.use("*", (c, next) =>
    c.req.method === "POST" &&
    (c.req.path === "/api/transcribe" ||
      (options.storage &&
        (c.req.path.startsWith("/api/files/") ||
          /^\/api\/runner\/runs\/[^/]+\/(?:artifacts\/|preview-assets$)/.test(c.req.path))))
      ? next()
      : defaultBodyLimit(c, next),
  );
}

function mountDesktopCors(app: Hono, origin: string) {
  const desktopOrigins = new Set([
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
  ]);
  if (process.env.NODE_ENV !== "production") desktopOrigins.add("http://127.0.0.1:1420");
  const desktopCors = cors({
    origin: (requestOrigin) => (desktopOrigins.has(requestOrigin) ? requestOrigin : undefined),
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Authorization", "Content-Type", "X-Kipivo-Filename", "traceparent"],
    exposeHeaders: ["Content-Disposition", "X-Kipivo-SHA256"],
    maxAge: 600,
  });
  for (const path of ["/rpc/*", "/sse", "/api/files/*", "/api/workspaces/*", "/api/diagnostics"]) {
    app.use(path, async (c, next) => {
      const requestOrigin = c.req.header("origin");
      if (!requestOrigin || requestOrigin === origin) return next();
      if (!desktopOrigins.has(requestOrigin)) throw new ORPCError("FORBIDDEN");
      if (c.req.method !== "OPTIONS" && (c.req.header("cookie") || !c.req.header("authorization")))
        throw new ORPCError("UNAUTHORIZED");
      return desktopCors(c, next);
    });
  }
}

export function mountRoutes(
  app: Hono,
  options: ServerOptions,
  services: ControlPlaneServices,
  realtime: Realtime,
  origin: string,
) {
  const { db } = options;
  const { auth, channels, computers, rpc, takeover, limiter, webhooks, metrics, gateway } =
    services;
  metrics.mount(app, db, gateway);
  app.get("/api/diagnostics", async (c) => {
    await authenticateUser(auth, c.req.raw.headers);
    return c.json({ enabled: services.telemetry.enabled }, 200, { "Cache-Control": "no-store" });
  });
  app.post("/api/diagnostics", async (c) => {
    if (!services.telemetry.enabled) return c.notFound();
    const userId = await authenticateUser(auth, c.req.raw.headers);
    const wait = await limiter.check("rpc", userId);
    if (wait) return limitResponse(wait);
    const value = clientDiagnostic.safeParse(await c.req.json().catch(() => null));
    if (!value.success) throw new ORPCError("BAD_REQUEST");
    await services.telemetry.diagnostic(value.data);
    return c.body(null, 204);
  });
  mountOps(app, db, auth, realtime, gateway, origin, options.ops, metrics.rateLimitHotspots);
  app.get("/api/workspaces/:workspaceId/usage.csv", async (c) => {
    const userId = await authenticateUser(auth, c.req.raw.headers);
    const workspaceId = id.safeParse(c.req.param("workspaceId"));
    const period = usagePeriod.safeParse(c.req.query("period") ?? "month");
    if (!workspaceId.success || !period.success) throw new ORPCError("BAD_REQUEST");
    return usageCsv(db, userId, workspaceId.data, period.data);
  });
  app.post("/api/stripe/webhook", (c) => services.billing?.receive(c.req.raw) ?? c.notFound());
  const readiness = (checkSchema: boolean) =>
    dependenciesReady(
      async () => {
        if (checkSchema) {
          // Fail readiness while the deployment has not finished applying runtime migrations.
          await db.execute(sql`SELECT failure_code FROM messages LIMIT 0`);
          await db.execute(sql`SELECT id FROM usage_ledger LIMIT 0`);
          await db.execute(sql`SELECT storage_key FROM account_file_deletions LIMIT 0`);
          await db.execute(sql`SELECT id FROM webhook_deliveries LIMIT 0`);
          await db.execute(sql`SELECT id FROM oauth_access_tokens LIMIT 0`);
          await db.execute(sql`SELECT id FROM notifications LIMIT 0`);
          await db.execute(sql`SELECT workspace_id, role FROM workspace_members LIMIT 0`);
          await db.execute(sql`SELECT token_hash FROM workspace_invitations LIMIT 0`);
          await db.execute(sql`SELECT credential_id FROM passkeys LIMIT 0`);
          await db.execute(sql`SELECT user_id FROM two_factors LIMIT 0`);
          await db.execute(sql`SELECT project_id FROM project_path_rules LIMIT 0`);
          await db.execute(sql`SELECT changed_files FROM runs LIMIT 0`);
          await db.execute(sql`SELECT enabled FROM billing_configuration LIMIT 0`);
          await db.execute(sql`SELECT registered_by_user_id FROM runners LIMIT 0`);
          await db.execute(sql`SELECT id FROM ops_audit_logs LIMIT 0`);
          await db.execute(sql`SELECT ref_hash FROM prompt_links LIMIT 0`);
        } else await db.execute(sql`SELECT 1`);
      },
      async () => {
        if ((await realtime.redis.send("PING", [])) !== "PONG")
          throw new Error("Redis ping failed");
      },
    );
  for (const path of ["/healthz", "/readyz"] as const)
    app.get(path, async (c) => {
      c.header("Cache-Control", "no-store");
      const ok = await readiness(path === "/readyz");
      return c.json({ ok }, ok ? 200 : 503);
    });
  app.post("/internal/sandbox/takeover", async (c) => {
    if (!computers) return c.notFound();
    const body = await c.req.json().catch(() => undefined);
    const result = await takeover.request(c.req.raw.headers, body);
    c.header("Cache-Control", "no-store");
    return c.json(result);
  });
  // The device code is claimed inside the CSRF-checked browser form submission.
  app.post("/webhooks/:triggerId", (c) => webhooks.receive(c.req.raw, c.req.param("triggerId")));
  app.post("/channels/:provider/webhook", (c) =>
    channels.webhook(c.req.raw, c.req.param("provider")),
  );
  app.get(`${authPath}/device`, (c) => c.notFound());
  app.on(["GET", "POST"], `${authPath}/*`, async (c) => {
    if (
      c.req.method === "POST" &&
      limitedAuthPaths.has(c.req.path.slice(authPath.length + 1).replace(/\/+$/, ""))
    ) {
      const retry = await limiter.check("auth", c.req.header("x-kipivo-client-ip") ?? "unknown");
      if (retry) return limitResponse(retry);
    }
    await rejectFrozenCredential(auth, c.req.raw.headers);
    return handleAuthRequest(auth, c.req.raw);
  });
  mountMcp(app, auth, services.botServices, origin, limiter);
  mountDevicePage(app, auth, options.auth);
  mountNativeAuth(app, db, auth, origin, "desktop");
  mountNativeAuth(app, db, auth, origin, "mobile");
  mountDesktopCors(app, origin);
  mountWorkspaceExports(app, db, auth, origin, limiter);
  mountTranscription(app, db, auth, limiter, services.settings, options.voice);
  mountTerminalHooks(
    app,
    db,
    realtime,
    createApprovalPush(db, {
      ...options.push,
      changed: (workspaceId) => realtime.changed(workspaceId),
    }),
  );
  if (options.storage) {
    app.use("/api/files/*", async (c, next) => {
      if (c.req.method !== "POST") return next();
      const userId = await authenticateUser(auth, c.req.raw.headers);
      const retry = await limiter.check("files", userId);
      return retry ? limitResponse(retry) : next();
    });
    mountFiles(app, db, auth, options.storage);
  }
  app.post("/api/runner/logout", async (c) => {
    const runner = await authenticateRunner(db, c.req.raw.headers);
    if (runner.kind !== "local") throw new ORPCError("FORBIDDEN");
    await db.transaction(async (tx) => {
      await lockRunner(tx, runner.id);
      await authenticateRunner(tx, c.req.raw.headers);
      await tx
        .update(runnerTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(runnerTokens.runnerId, runner.id), isNull(runnerTokens.revokedAt)));
    });
    audit("runner_revoked", { runner_id: runner.id, workspace_id: runner.workspaceId });
    await gateway.revoke(runner.id);
    await realtime.changed(runner.workspaceId);
    return c.body(null, 204, { "Cache-Control": "no-store" });
  });
  app.all("/rpc/*", async (c) => {
    const operation = c.req.path.slice(5).replace(/^\/+|\/+$/g, "");
    const isWrite = !["GET", "HEAD", "OPTIONS"].includes(c.req.method) && !rpcReads.has(operation);
    const session =
      isWrite && operation !== "binding/link" && operation !== "binding/unlink"
        ? await authenticateSession(auth, c.req.raw.headers)
        : undefined;
    if (session) {
      const retry = await limiter.check("rpc", session.user.id);
      if (retry) return limitResponse(retry);
      if (
        operation === "account/changePassword" ||
        operation === "account/delete" ||
        operation === "account/disableTwoFactor" ||
        operation === "account/finishPasskeyProof" ||
        operation === "account/preparePasskeyManagement"
      ) {
        const authRetry = await limiter.check(
          "auth",
          c.req.header("x-kipivo-client-ip") ?? "unknown",
        );
        if (authRetry) return limitResponse(authRetry);
      }
    }
    const result = await rpc.handle(c.req.raw, {
      prefix: "/rpc",
      context: { headers: c.req.raw.headers, session },
    });
    if (!result.matched) return c.notFound();
    const headers = new Headers(result.response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(result.response.body, { status: result.response.status, headers });
  });
  app.get("/sse", async (c) => {
    const { user, session } = await authenticateSession(auth, c.req.raw.headers);
    const topics = await authorizedTopics(db, user.id, new URL(c.req.url));
    return sseStream(
      realtime,
      topics,
      c.req.raw.signal,
      async (topic) => {
        if (!(await sessionStillActive(db, user.id, session.id)))
          throw new ORPCError("UNAUTHORIZED");
        await authorizeTopic(db, user.id, topic);
      },
      metrics.openSse(),
    );
  });
}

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
