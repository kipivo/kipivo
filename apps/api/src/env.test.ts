import { readTestDatabaseUrl } from "@kipivo/db/testing";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const database = "postgres://localhost/kipivo_test";

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", database);
  vi.stubEnv("BETTER_AUTH_URL", "http://127.0.0.1:3001");
  vi.stubEnv("BETTER_AUTH_SECRET", crypto.randomUUID());
  vi.stubEnv("PORT", undefined);
  vi.stubEnv("NITRO_PORT", undefined);
  vi.stubEnv("NITRO_UNIX_SOCKET", undefined);
});

afterEach(() => vi.unstubAllEnvs());

test("uses port 3001 with or without matching server settings", async () => {
  expect((await import("./env")).apiEnv.PORT).toBe(3001);
  vi.stubEnv("PORT", "3001");
  vi.stubEnv("NITRO_PORT", "3001");
  vi.resetModules();
  expect((await import("./env")).apiEnv.PORT).toBe(3001);
});

test.each([
  ["PORT", "4010"],
  ["PORT", "0"],
  ["PORT", "3001abc"],
  ["NITRO_PORT", "4010"],
  ["NITRO_UNIX_SOCKET", "/tmp/kipivo.sock"],
] as const)("rejects conflicting listener setting %s=%s", async (key, value) => {
  vi.stubEnv(key, value);
  await expect(import("./env")).rejects.toThrow(key);
});

test("reports invalid server settings without exposing credentials", async () => {
  const marker = crypto.randomUUID().slice(0, 16);
  vi.stubEnv("DATABASE_URL", `https://user:${marker}@example.com/db`);
  vi.stubEnv("BETTER_AUTH_SECRET", marker);
  vi.stubEnv("BETTER_AUTH_URL", undefined);
  const result = import("./env");
  await expect(result).rejects.toThrow("DATABASE_URL");
  await expect(result).rejects.toThrow("BETTER_AUTH_SECRET");
  await expect(result).rejects.toThrow("BETTER_AUTH_URL");
  await expect(result).rejects.not.toThrow(marker);
});

test("only an explicit, dedicated PostgreSQL URL enables external database tests", () => {
  expect(readTestDatabaseUrl({ DATABASE_URL: database })).toBeUndefined();
  expect(readTestDatabaseUrl({ TEST_DATABASE_URL: database })).toBe(database);
  expect(() =>
    readTestDatabaseUrl({ TEST_DATABASE_URL: "postgres://localhost/kipivo_next" }),
  ).toThrow("TEST_DATABASE_URL");
});
