import { expect, spyOn, test } from "bun:test";
import { sql } from "drizzle-orm";
import { dependenciesReady } from "../src/health";
import { harness } from "./harness";

test("GET /healthz is public, uncached, and hides dependency failures", async () => {
  const app = await harness({ devLogin: false, sweepMs: 60_000 });
  async function check(status: number, ok: boolean) {
    const response = await fetch(new URL("/healthz", app.url));
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok });
  }
  try {
    await check(200, true);
    const execute = spyOn(app.db, "execute").mockImplementationOnce(() => {
      throw new Error("Fixture database failure with internal connection details");
    });
    try {
      await check(503, false);
    } finally {
      execute.mockRestore();
    }
  } finally {
    await app.close();
  }
});

test("health checks start together and return false on a Redis failure or deadline", async () => {
  const stalled = Promise.withResolvers<void>();
  const calls: string[] = [];
  const result = dependenciesReady(
    () => {
      calls.push("postgres");
      return stalled.promise;
    },
    async () => {
      calls.push("redis");
      throw new Error("Fixture Redis failure");
    },
  );
  expect(await result).toBe(false);
  expect(calls).toEqual(["postgres", "redis"]);
  expect(
    await dependenciesReady(
      async () => {},
      () => stalled.promise,
      10,
    ),
  ).toBe(false);
  stalled.resolve();
});

test("GET /readyz checks that the current API schema is installed", async () => {
  const app = await harness({ devLogin: false, sweepMs: 60_000 });
  try {
    const ready = () => fetch(new URL("/readyz", app.url));
    expect((await ready()).status).toBe(200);
    await app.db.execute(sql`alter table messages rename column failure_code to fixture_old_code`);
    try {
      const response = await ready();
      expect(response.status).toBe(503);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.json()).toEqual({ ok: false });
      expect((await fetch(new URL("/healthz", app.url))).status).toBe(200);
    } finally {
      await app.db.execute(
        sql`alter table messages rename column fixture_old_code to failure_code`,
      );
    }
  } finally {
    await app.close();
  }
});
