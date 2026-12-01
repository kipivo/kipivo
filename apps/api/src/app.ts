import { configureEntitlements } from "./billing/entitlements";
import { sql } from "drizzle-orm";
import { createHttpApp } from "./control-plane/http";
import { serveHttp } from "./control-plane/listener";
import type { ServerOptions } from "./control-plane/options";
import { createServices } from "./control-plane/services";
import { startBackgroundWorkers } from "./control-plane/workers";
import { log } from "./observability";
import { Realtime } from "./realtime";
import { readApiRuntimeEnv } from "./env";

export type { ServerOptions } from "./control-plane/options";

export async function createControlPlane(options: ServerOptions) {
  const { db } = options;
  const runtime = options.runtime ?? readApiRuntimeEnv();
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

  const services = createServices(options, realtime, database.name, runtime);
  const { botServices, channels, computers, gateway } = services;
  const app = createHttpApp({ options, services, realtime, runtime });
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
