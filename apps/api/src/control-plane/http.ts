import { clientDiagnostic } from "../telemetry/transport";
import { mountOps } from "../ops/routes";
import { usageCsv } from "../usage/summary";
import { id, usagePeriod } from "@kipivo/protocol";
import { mountWorkspaceExports } from "../productivity/workspace-export";
import { mountTranscription } from "../agent/transcription";
import { ORPCError } from "@orpc/server";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { routePath } from "hono/route";
import { dependenciesReady } from "../health";
import { audit, log, logRoute, safeError } from "../observability";
import type { Realtime } from "../realtime";
import { authenticateUser } from "../rpc";
import { createApprovalPush } from "../push";
import { mountTerminalHooks } from "../runners/terminal-hooks";
import { lockRunner } from "../runners/runner-messages";
import { runnerTokens } from "@kipivo/db/schema";
import { authenticateRunner } from "../runners/runner-tokens";
import { mountFiles } from "../storage/routes";
import { limitResponse } from "./rate-limit";
import { mountAuthRoutes } from "./http-auth";
import { mountRpcRoutes, mountSseRoutes } from "./http-realtime";
import type { ServerOptions } from "./options";
import type { ControlPlaneServices } from "./services";

function mountMiddleware(app: Hono, options: ServerOptions) {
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

function mountRoutes(
  app: Hono,
  options: ServerOptions,
  services: ControlPlaneServices,
  realtime: Realtime,
  origin: string,
  runtime: NonNullable<ServerOptions["runtime"]>,
) {
  const { db } = options;
  const { auth, channels, computers, takeover, limiter, webhooks, metrics, gateway } = services;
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
  mountAuthRoutes(app, options, services, origin, runtime.production);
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
  mountRpcRoutes(app, services);
  mountSseRoutes(app, options, services, realtime);
}

export function createHttpApp({
  options,
  services,
  realtime,
  runtime,
}: {
  options: ServerOptions;
  services: ControlPlaneServices;
  realtime: Realtime;
  runtime: NonNullable<ServerOptions["runtime"]>;
}) {
  const app = new Hono();
  const origin = new URL(options.auth.baseUrl).origin;
  mountMiddleware(app, options);
  mountRoutes(app, options, services, realtime, origin, runtime);
  return app;
}
