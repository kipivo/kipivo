import { maxFileBytes } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { sql } from "drizzle-orm";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { routePath } from "hono/route";
import { authPath, handleAuthRequest } from "../auth/auth";
import { mountNativeAuth } from "../auth/desktop-auth";
import { mountDevicePage } from "../auth/device-page";
import { dependenciesReady } from "../health";
import { log, logScope, observeRequest, safeError } from "../observability";
import type { Realtime } from "../realtime";
import { authenticateUser } from "../rpc";
import type { RunnerGateway } from "../runners/runner-gateway";
import { authenticateRunner } from "../runners/runner-tokens";
import { authorizedTopics, sseStream } from "../sse";
import { mountFiles } from "../storage/routes";
import type { ServerOptions } from "./options";
import type { ControlPlaneServices } from "./services";

export function mountMiddleware(app: Hono, options: ServerOptions) {
  app.onError((error, c) => {
    if (error instanceof ORPCError)
      return c.json(
        { error: error.code },
        error.status as 400 | 401 | 403 | 404 | 409 | 410 | 413 | 415 | 502 | 503,
      );
    log("error", "request_failed", {
      method: c.req.method,
      path: routePath(c, -1),
      ...safeError(error),
    });
    return c.json({ error: "INTERNAL_SERVER_ERROR" }, 500);
  });
  const defaultBodyLimit = bodyLimit({ maxSize: 1024 * 1024 });
  app.use("*", (c, next) =>
    options.storage &&
    c.req.method === "POST" &&
    (c.req.path.startsWith("/api/files/") ||
      /^\/api\/runner\/runs\/[^/]+\/artifacts\//.test(c.req.path))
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
    allowHeaders: ["Authorization", "Content-Type", "X-Kipivo-Filename"],
    exposeHeaders: ["Content-Disposition", "X-Kipivo-SHA256"],
    maxAge: 600,
  });
  for (const path of ["/rpc/*", "/sse", "/api/files/*"]) {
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
  const { auth, channels, computers, rpc, takeover } = services;
  const readiness = (checkSchema: boolean) =>
    dependenciesReady(
      async () => {
        if (checkSchema) {
          // Fail readiness while the deployment has not finished applying runtime migrations.
          await db.execute(sql`SELECT failure_code FROM messages LIMIT 0`);
          await db.execute(sql`SELECT id FROM usage_ledger LIMIT 0`);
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
  app.post("/channels/telegram/webhook", (c) => channels.webhook(c.req.raw));
  app.get(`${authPath}/device`, (c) => c.notFound());
  app.on(["GET", "POST"], `${authPath}/*`, (c) => handleAuthRequest(auth, c.req.raw));
  mountDevicePage(app, auth, options.auth);
  mountNativeAuth(app, db, auth, origin, "desktop");
  mountNativeAuth(app, db, auth, origin, "mobile");
  mountDesktopCors(app, origin);
  if (options.storage) mountFiles(app, db, auth, options.storage);
  app.all("/rpc/*", async (c) => {
    const result = await rpc.handle(c.req.raw, {
      prefix: "/rpc",
      context: { headers: c.req.raw.headers },
    });
    if (!result.matched) return c.notFound();
    const headers = new Headers(result.response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(result.response.body, { status: result.response.status, headers });
  });
  app.get("/sse", async (c) => {
    const userId = await authenticateUser(auth, c.req.raw.headers);
    const topics = await authorizedTopics(db, userId, new URL(c.req.url));
    return sseStream(realtime, topics, c.req.raw.signal);
  });
}

export function serveHttp(app: Hono, options: ServerOptions, gateway: RunnerGateway) {
  const { db } = options;
  return Bun.serve({
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port ?? 0,
    maxRequestBodySize: options.storage
      ? Math.max(1024 * 1024, options.storage.limit ?? maxFileBytes)
      : 1024 * 1024,
    websocket: gateway.websocket,
    fetch(request, server) {
      return observeRequest(options.log, async () => {
        const path = new URL(request.url).pathname;
        if (path === "/ws/runner") {
          try {
            const runner = await authenticateRunner(db, request.headers);
            logScope(runner.workspaceId);
            if (server.upgrade(request, { data: gateway.data(runner.id) })) return;
            return new Response("WebSocket upgrade required", { status: 426 });
          } catch (error) {
            if (error instanceof ORPCError) return new Response("Unauthorized", { status: 401 });
            log("error", "runner_authentication_failed");
            return new Response("Internal server error", { status: 500 });
          }
        }
        if (path === "/sse") server.timeout(request, 0);
        return app.fetch(request);
      });
    },
  });
}
