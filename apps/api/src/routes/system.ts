import { deploymentVersion } from "@kipivo/config/deployment";
import type { ServiceCapabilities } from "@kipivo/contract/api";
import { checkDatabaseReady, type Database } from "@kipivo/db";
import { generateOpenApiSpec } from "@kipivo/rpc/server";
import { Hono } from "hono";

// A stalled database may outlive a probe. Allow at most one outstanding query per API instance.
export function readinessProbe(check: () => Promise<void>, timeoutMs = 2000) {
  let pending: Promise<boolean> | undefined;
  return async () => {
    pending ??= Promise.resolve()
      .then(check)
      .then(
        () => true,
        () => false,
      )
      .finally(() => {
        pending = undefined;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
}

export function createSystemRoutes(
  baseURL: string,
  db: Database,
  capabilities: ServiceCapabilities,
) {
  const routes = new Hono();
  let cachedSpec: Promise<Awaited<ReturnType<typeof generateOpenApiSpec>>> | undefined;
  const ready = readinessProbe(() => checkDatabaseReady(db));
  const version = deploymentVersion(process.env);

  routes.get("/health", (c) => c.json({ ok: true }));
  routes.get("/ready", async (c) => {
    const database = await ready();
    return c.json({ ok: database, services: { database } }, database ? 200 : 503);
  });
  routes.get("/version", (c) => c.json({ version }));
  routes.get("/capabilities", (c) => c.json(capabilities));
  routes.get("/openapi.json", async (c) => {
    cachedSpec ??= generateOpenApiSpec(baseURL);
    return c.json(await cachedSpec);
  });
  return routes;
}
