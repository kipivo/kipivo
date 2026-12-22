import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "vitest";
import { createRelayServer, resolveRelayConfig } from "./server.js";

test("serves /health and returns 404 for unknown routes", async ({ onTestFinished }) => {
  const server = createRelayServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  );

  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("cache-control"), "no-store");
  assert.deepEqual(await health.json(), { ok: true, service: "relay" });

  const missing = await fetch(`${base}/unknown`);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "NOT_FOUND" });
});

test("resolves host and port from environment with validation", () => {
  assert.deepEqual(resolveRelayConfig({}), { host: "127.0.0.1", port: 3102 });
  assert.deepEqual(resolveRelayConfig({ HOST: "::", PORT: "8080" }), { host: "::", port: 8080 });
  assert.deepEqual(resolveRelayConfig({ RELAY_PORT: "4102" }), { host: "127.0.0.1", port: 4102 });
  assert.throws(() => resolveRelayConfig({ PORT: "0" }), /Invalid relay port/);
  assert.throws(() => resolveRelayConfig({ PORT: "abc" }), /Invalid relay port/);
});
