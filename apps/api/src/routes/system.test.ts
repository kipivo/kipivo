import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, vi } from "vitest";
import { createApi } from "../app.js";
import { databaseTest } from "../test-support/database.js";
import { readinessProbe } from "./system.js";

test("readiness times out and shares a stalled probe until it settles", async () => {
  const pending = Promise.withResolvers<void>();
  const check = vi.fn(() => pending.promise);
  const ready = readinessProbe(check, 10);
  assert.deepEqual(await Promise.all([ready(), ready()]), [false, false]);
  assert.equal(check.mock.calls.length, 1);
  const next = ready();
  pending.resolve();
  assert.equal(await next, true);
  assert.equal(await ready(), true);
  assert.equal(check.mock.calls.length, 2);
});

databaseTest(
  "readiness checks the migrated schema separately from liveness and hides failure details",
  async ({ database }) => {
    const baseURL = "http://localhost:3100";
    const api = createApi(database.db, { baseURL, secret: randomBytes(32).toString("base64url") });
    const get = (name: string) => api(new Request(baseURL + "/api/" + name));
    const ready = await get("ready");
    assert.equal(ready.status, 200);
    assert.equal(ready.headers.get("cache-control"), "no-store");
    assert.deepEqual(await ready.json(), { ok: true, services: { database: true } });
    await database.exec('ALTER TABLE "provider_credentials" RENAME TO "not_ready"');
    const down = await get("ready");
    assert.equal(down.status, 503);
    assert.deepEqual(await down.json(), { ok: false, services: { database: false } });
    assert.equal((await get("health")).status, 200);
    assert.equal((await get("version")).headers.get("cache-control"), "no-store");
    await database.exec('ALTER TABLE "not_ready" RENAME TO "provider_credentials"');
    assert.equal((await get("ready")).status, 200);
    await database.exec('ALTER TABLE "device_code" RENAME TO "not_ready"');
    assert.equal((await get("ready")).status, 503);
    await database.exec('ALTER TABLE "not_ready" RENAME TO "device_code"');
    assert.equal((await get("ready")).status, 200);
  },
);
