import { accountSettings } from "./settings/account";
import { integrationActions } from "./integrations/actions";
import { integrationRegistry } from "./integrations/registry";
import { maxFileBytes } from "@kipivo/protocol";
import { sql } from "drizzle-orm";
import { ORPCError } from "@orpc/server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import type { BotRuntime } from "./agent";
import { authPath, createAuth, type AuthOptions } from "./auth";
import type { BotServices } from "./bots";
import { createCloudTurns } from "./cloud-turns";
import { createChannelGateway } from "./channels";
import type { TelegramOptions } from "./channels/telegram";
import type { Db } from "./db";
import { mountDesktopAuth } from "./desktop-auth";
import { mountDevicePage } from "./device-page";
import { dependenciesReady } from "./health";
import {
  createApprovalPush,
  createBudgetPush,
  createRoutineReportPush,
  createRunPush,
  createTakeoverPush,
} from "./push";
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
    void channels.flush().catch((error) => console.error("Channel delivery failed", error));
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
    console.error("API request failed", error);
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
  app.get("/healthz", async (c) => {
    c.header("Cache-Control", "no-store");
    const ok = await dependenciesReady(
      () => db.execute(sql`SELECT 1`),
      async () => {
        if ((await realtime.redis.send("PING", [])) !== "PONG")
          throw new Error("Redis ping failed");
      },
    );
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
  app.on(["GET", "POST"], `${authPath}/*`, (c) => auth.handler(c.req.raw));
  mountDevicePage(app, auth, options.auth);
  mountDesktopAuth(app, db, auth, origin);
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
    async fetch(request, server) {
      const path = new URL(request.url).pathname;
      if (path === "/ws/runner") {
        try {
          const runner = await authenticateRunner(db, request.headers);
          if (server.upgrade(request, { data: gateway.data(runner.id) })) return;
          return new Response("WebSocket upgrade required", { status: 426 });
        } catch (error) {
          if (error instanceof ORPCError) return new Response("Unauthorized", { status: 401 });
          console.error("Runner authentication failed", error);
          return new Response("Internal server error", { status: 500 });
        }
      }
      if (path === "/sse") server.timeout(request, 0);
      return app.fetch(request);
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
          .catch(() => console.error("Sandbox maintenance failed"))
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
      await channels.flush().catch((error) => console.error("Channel delivery failed", error));
      realtime.close();
    },
  };
}
