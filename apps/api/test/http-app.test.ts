import { expect, test } from "bun:test";
import { createHttpApp } from "../src/control-plane/http";
import { createServices } from "../src/control-plane/services";
import { readApiRuntimeEnv } from "../src/env";
import { Realtime, defaultRedisUrl } from "../src/realtime";
import { createTestDatabase } from "./database";

test("assembles HTTP with injected services and no Bun listener", async () => {
  const database = await createTestDatabase();
  const options = {
    db: database.db,
    redisUrl: process.env.TEST_REDIS_URL ?? defaultRedisUrl,
    auth: { baseUrl: "https://kipivo.example.test", secret: crypto.randomUUID() },
  };
  const realtime = new Realtime(options.redisUrl);
  try {
    await realtime.start();
    const runtime = readApiRuntimeEnv({ NODE_ENV: "production" });
    const services = createServices(options, realtime, database.name, runtime);
    const app = createHttpApp({ options, services, realtime, runtime });

    const readiness = await app.request("/readyz");
    expect(readiness.status).toBe(200);
    expect(await readiness.json()).toEqual({ ok: true });
    const preflight = await app.request("/rpc/runs/get", {
      method: "OPTIONS",
      headers: {
        origin: "tauri://localhost",
        "access-control-request-method": "POST",
        "access-control-request-headers": "Authorization",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("tauri://localhost");
    const cookie = await app.request("/sse", {
      headers: { origin: "tauri://localhost", cookie: "better-auth.session_token=fixture" },
    });
    expect(cookie.status).toBe(401);
    const unknownOrigin = await app.request("/rpc/runs/get", {
      headers: { origin: "http://127.0.0.1:1420" },
    });
    expect(unknownOrigin.status).toBe(403);
  } finally {
    realtime.close();
    await database.drop();
  }
});
