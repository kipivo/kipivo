import { accountSettings } from "./settings/account";
import { integrationActions } from "./integrations/actions";
import { integrationRegistry } from "./integrations/registry";
import { maxFileBytes } from "@kipivo/protocol";
import { sql } from "drizzle-orm";
import { ORPCError } from "@orpc/server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { routePath } from "hono/route";
import type { BotRuntime } from "./agent";
import { authPath, createAuth, handleAuthRequest, type AuthOptions } from "./auth";
import type { BotServices } from "./bots";
import { createCloudTurns } from "./cloud-turns";
import { createChannelGateway } from "./channels";
import type { TelegramOptions } from "./channels/telegram";
import type { Db } from "./db";
import { mountNativeAuth } from "./desktop-auth";
import { mountDevicePage } from "./device-page";
import { dependenciesReady } from "./health";
import {
  createApprovalPush,
  createBudgetPush,
  createRoutineReportPush,
  createRunPush,
  createTakeoverPush,
} from "./push";
import { log, logScope, observeRequest, safeError, type LogSink } from "./observability";
import { Realtime } from "./realtime";
import { authenticateUser, createRpcHandler } from "./rpc";
import { startRoutineScheduler } from "./routine-scheduler";
import { RunnerGateway } from "./runner-gateway";
import { RunnerLeases } from "./runner-leases";
import { authenticateRunner } from "./runner-tokens";
import {
  createComputerService,
  type ComputerService,
  type ComputerServiceOptions,
} from "./sandbox/computers";
import { createTakeoverService } from "./sandbox/takeover";
import { authorizedTopics, sseStream } from "./sse";
import { mountFiles, type StorageOptions } from "./storage/routes";

export interface ServerOptions {
  log?: LogSink;
  db: Db;
  redisUrl: string;
  auth: AuthOptions;
  storage?: StorageOptions;
  push?: Parameters<typeof createRunPush>[1];
  telegram?: TelegramOptions;
  botRuntime?: BotRuntime;
  settingsSecret?: string;
  mcpExecute?: ReturnType<typeof integrationRegistry>["call"];
  sandbox?: Omit<ComputerServiceOptions, "onRunnerReady" | "onError"> & { maintenanceMs?: number };
  routineIntervalMs?: number;
  hostname?: string;
  port?: number;
  lostGraceMs?: number;
  sweepMs?: number;
  dispatchTimeoutMs?: number;
}

export async function createControlPlane(options: ServerOptions) {
  const { db } = options;
  const [database] = await db.execute<{ name: string }>(sql`select current_database() as name`);
  if (!database) throw new Error("Could not identify the control plane database");
  const realtime = new Realtime(options.redisUrl);
  try {
    await realtime.start();
  } catch (error) {
    realtime.close();
    throw error;
  }
  const auth = createAuth(db, options.auth);
  const notifyRoutineReport = createRoutineReportPush(db, options.push);
  const notifyApproval = createApprovalPush(db, options.push);
  const flushChannels = () => {
    void channels.flush().catch(() => log("error", "channel_delivery_failed"));
  };
  let computers: ComputerService | undefined;
  const gateway = new RunnerGateway(
    db,
    realtime,
    new RunnerLeases(realtime.redis, database.name),
    createRunPush(db, options.push),
    notifyApproval,
    {
      notifyRoutineReport,
      flushChannels,
      ensureSandboxRun: async (runId) => computers?.ensureForRun(runId),
      lostGraceMs: options.lostGraceMs ?? 600_000,
      sweepMs: options.sweepMs ?? 20_000,
      storage: options.storage?.adapter,
      dispatchTimeoutMs: options.dispatchTimeoutMs ?? 15_000,
    },
  );
  const app = new Hono();
  const mcp = integrationRegistry(db, options.auth.secret);
  const botServices: BotServices = {
    db,
    realtime,
    gateway,
    integrationActions: integrationActions(
      { db, realtime },
      mcp,
      notifyApproval,
      options.mcpExecute,
    ),
  };
  const settings = accountSettings(db, options.settingsSecret ?? options.auth.secret);
  if (options.settingsSecret) botServices.accountSettings = settings;
  const cloud =
    options.botRuntime &&
    createCloudTurns(
      botServices,
      options.botRuntime,
      notifyApproval,
      database.name,
      createBudgetPush(db, options.push),
    );
  botServices.cloud = cloud;
  const channels = createChannelGateway(botServices, options.telegram ?? {});
  if (options.sandbox) {
    computers = createComputerService(db, {
      ...options.sandbox,
      onRunnerReady: (runnerId) => gateway.wake(runnerId),
    });
  }
  const takeover = createTakeoverService({
    db,
    browser: (computerId, operation, tx) => {
      if (!computers) throw new ORPCError("SERVICE_UNAVAILABLE");
      return computers.browser(computerId, operation, tx);
    },
    changed: (workspaceId, runId) => realtime.changed(workspaceId, runId),
    notifyTakeover: createTakeoverPush(db, options.push),
  });
  const rpc = createRpcHandler(
    botServices,
    auth,
    channels,
    notifyRoutineReport,
    computers,
    takeover,
    mcp,
    settings,
  );
  const origin = new URL(options.auth.baseUrl).origin;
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

  const server = Bun.serve({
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

  const stopRoutines = startRoutineScheduler(botServices, {
    redis: realtime.redis,
    database: database.name,
    intervalMs: options.routineIntervalMs,
  });
  flushChannels();
  cloud?.wake();
  let computerWork: Promise<void> | undefined;
  const computerTimer = computers
    ? setInterval(() => {
        computerWork ??= (async () => {
          await computers.ensureQueued();
          await computers.suspendIdle();
        })()
          .catch(() => log("error", "sandbox_maintenance_failed"))
          .finally(() => {
            computerWork = undefined;
          });
      }, options.sandbox?.maintenanceMs ?? 30_000)
    : undefined;
  computerTimer?.unref();
  return {
    url: server.url,
    botServices,
    channels,
    computers,
    async close() {
      if (computerTimer) clearInterval(computerTimer);
      await computerWork;
      await stopRoutines();
      await cloud?.close();
      await gateway.stop();
      await server.stop(true);
      await channels.flush().catch(() => log("error", "channel_delivery_failed"));
      realtime.close();
    },
  };
}
