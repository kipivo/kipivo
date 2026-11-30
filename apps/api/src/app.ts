import { configureEntitlements } from "./billing/entitlements";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { mountMiddleware, mountRoutes, serveHttp } from "./control-plane/http";
import type { ServerOptions } from "./control-plane/options";
import { createServices } from "./control-plane/services";
import { startBackgroundWorkers } from "./control-plane/workers";
import { log } from "./observability";
import { Realtime } from "./realtime";

export type { ServerOptions } from "./control-plane/options";

export async function createControlPlane(options: ServerOptions) {
  const { db } = options;
  const [database] = await db.execute<{ name: string }>(sql`select current_database() as name`);
  if (!database) throw new Error("Could not identify the control plane database");
  await configureEntitlements(db, options.billing?.catalog.plans);
  const realtime = new Realtime(options.redisUrl);
  try {
    await realtime.start();
  } catch (error) {
    realtime.close();
    throw error;
  }

  const services = createServices(options, realtime, database.name);
  const { botServices, channels, computers, gateway } = services;
  const app = new Hono();
  const origin = new URL(options.auth.baseUrl).origin;
  mountMiddleware(app, options);
  mountRoutes(app, options, services, realtime, origin);
  const server = serveHttp(app, options, gateway, services.telemetry);
  const stopBackgroundWorkers = startBackgroundWorkers(options, services, realtime, database.name);

  return {
    url: server.url,
    botServices,
    channels,
    computers,
    async close() {
      await stopBackgroundWorkers();
      await gateway.stop();
      await server.stop(true);
      await channels.flush().catch(() => log("error", "channel_delivery_failed"));
      await services.issueSync.flush().catch(() => log("error", "issue_delivery_failed"));
      realtime.close();
    },
  };
}
