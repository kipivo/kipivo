import { expect, spyOn, test } from "bun:test";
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
