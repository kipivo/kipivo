import { emailPreset } from "@kipivo/email/env";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type Database } from "@kipivo/db";
import { openTestDatabase, readTestDatabaseUrl, type TestDatabaseClient } from "@kipivo/db/testing";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import viteConfig, { loadApiServeEnv } from "../vite.config";

const database = "postgres://localhost/kipivo_test";

beforeEach(() => {
  vi.resetModules();
  for (const key of Object.keys(emailPreset.server)) vi.stubEnv(key, undefined);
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
  for (const invalid of [
    "",
    "   ",
    "not-a-url",
    "postgres://localhost/kipivo_next",
    "postgres://localhost/kipivo_test?dbname=prod",
    "postgres://localhost/kipivo_test?DBNAME=prod",
    "postgres://localhost/kipivo_test?%64bname=prod",
    "postgres://localhost/kipivo_test?dbname=kipivo_test&dbname=prod",
    "postgres://localhost/kipivo_test?sslmode=disable",
    "postgres://localhost/kipivo_test?",
    "postgres://localhost/kipivo_test#fragment",
  ]) {
    expect(() => readTestDatabaseUrl({ TEST_DATABASE_URL: invalid })).toThrow("TEST_DATABASE_URL");
  }
});

function fakeClient(execute: () => Promise<unknown>): TestDatabaseClient & {
  close: ReturnType<typeof vi.fn>;
} {
  return {
    db: { execute } as unknown as Database,
    close: vi.fn(async () => {}),
  };
}

test("openTestDatabase uses memory when TEST_DATABASE_URL is absent and rejects invalid overrides before connecting", async () => {
  const memoryClient = fakeClient(async () => [{ name: "memory" }]);
  const openExternal = vi.fn();
  const createMemory = vi.fn(async () => memoryClient);

  const selected = await openTestDatabase({
    runtimeEnv: { DATABASE_URL: database },
    openExternal,
    createMemory,
  });
  expect(selected).toBe(memoryClient);
  expect(openExternal).not.toHaveBeenCalled();
  expect(createMemory).toHaveBeenCalledTimes(1);

  for (const invalid of [
    "",
    "postgres://localhost/kipivo_next",
    "postgres://localhost/kipivo_test?dbname=prod",
  ]) {
    await expect(
      openTestDatabase({
        runtimeEnv: { TEST_DATABASE_URL: invalid },
        openExternal,
        createMemory,
      }),
    ).rejects.toThrow("TEST_DATABASE_URL");
  }
  expect(openExternal).not.toHaveBeenCalled();
  expect(createMemory).toHaveBeenCalledTimes(1);
});

test("openTestDatabase verifies current_database() and closes unexpected or failing connections", async () => {
  const matching = fakeClient(async () => [{ name: "kipivo_test" }]);
  const opened = await openTestDatabase({
    runtimeEnv: { TEST_DATABASE_URL: database },
    openExternal: () => matching,
  });
  expect(opened).toBe(matching);
  expect(matching.close).not.toHaveBeenCalled();

  const wrongDb = fakeClient(async () => [{ name: "kipivo_next" }]);
  await expect(
    openTestDatabase({
      runtimeEnv: { TEST_DATABASE_URL: database },
      openExternal: () => wrongDb,
    }),
  ).rejects.toThrow("kipivo_test");
  expect(wrongDb.close).toHaveBeenCalledTimes(1);

  const failing = fakeClient(async () => {
    throw new Error("connection refused");
  });
  await expect(
    openTestDatabase({
      runtimeEnv: { TEST_DATABASE_URL: database },
      openExternal: () => failing,
    }),
  ).rejects.toThrow("connection refused");
  expect(failing.close).toHaveBeenCalledTimes(1);
});

test("API database client applies finite queue, query, cancel and statement timeouts independently of migrations", async () => {
  const { apiDatabaseOptions, client: apiClient } = await import("./database");
  const migrationClient = openDatabase(database);
  try {
    expect(apiClient.sql.options.queue_timeout).toBe(
      apiDatabaseOptions.postgresOptions.queue_timeout,
    );
    expect(apiClient.sql.options.query_timeout).toBe(
      apiDatabaseOptions.postgresOptions.query_timeout,
    );
    expect(apiClient.sql.options.cancel_timeout).toBe(
      apiDatabaseOptions.postgresOptions.cancel_timeout,
    );
    expect(apiClient.sql.options.queue_timeout).toBeGreaterThan(0);
    expect(apiClient.sql.options.query_timeout).toBeGreaterThan(
      apiClient.sql.options.queue_timeout,
    );
    expect(apiClient.sql.options.cancel_timeout).toBeGreaterThan(0);
    expect(apiClient.sql.options.connection.statement_timeout).toBe(
      apiDatabaseOptions.postgresOptions.connection.statement_timeout,
    );

    expect(migrationClient.sql.options.queue_timeout).toBe(0);
    expect(migrationClient.sql.options.query_timeout).toBe(0);
  } finally {
    await Promise.all([apiClient.close(), migrationClient.close()]);
  }
});

test("API Vite config pins preview loopback and filters serve environment keys without leaking values", async () => {
  vi.stubEnv("DATABASE_URL", undefined);
  vi.stubEnv("BETTER_AUTH_URL", undefined);
  vi.stubEnv("BETTER_AUTH_SECRET", undefined);

  const dir = mkdtempSync(join(tmpdir(), "kipivo-api-env-"));
  const secret = crypto.randomUUID();
  try {
    writeFileSync(
      join(dir, ".env"),
      [
        `DATABASE_URL=${database}`,
        "DATABASE_URL_EXTRA=ignored",
        "BETTER_AUTH_URL=http://127.0.0.1:3001",
        `BETTER_AUTH_SECRET=${secret}`,
        "BETTER_AUTH_EXTRA=ignored",
        "SMTP_HOST=mail.example.invalid",
        "SMTP_FROM=account@example.invalid",
        "SMTP_EXTRA=ignored",
        `TEST_DATABASE_URL=${database}`,
      ].join("\n"),
    );

    const runtimeEnv: Record<string, string | undefined> = {
      BETTER_AUTH_URL: "http://localhost:3001",
    };
    loadApiServeEnv("production", dir, runtimeEnv);
    expect(runtimeEnv.DATABASE_URL).toBe(database);
    expect(runtimeEnv.BETTER_AUTH_URL).toBe("http://localhost:3001");
    expect(runtimeEnv.BETTER_AUTH_SECRET).toBe(secret);
    expect(runtimeEnv.DATABASE_URL_EXTRA).toBeUndefined();
    expect(runtimeEnv.BETTER_AUTH_EXTRA).toBeUndefined();
    expect(runtimeEnv.SMTP_HOST).toBe("mail.example.invalid");
    expect(runtimeEnv.SMTP_EXTRA).toBeUndefined();
    expect(runtimeEnv.TEST_DATABASE_URL).toBeUndefined();

    expect(() =>
      loadApiServeEnv("production", dir, {
        PORT: "4010",
      }),
    ).toThrow("PORT");

    const marker = crypto.randomUUID().slice(0, 16);
    const badEnv: Record<string, string | undefined> = {
      DATABASE_URL: `https://user:${marker}@example.com/db`,
      BETTER_AUTH_URL: "not-a-url",
      BETTER_AUTH_SECRET: marker,
    };
    let message = "";
    try {
      loadApiServeEnv("production", dir, badEnv);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("DATABASE_URL");
    expect(message).toContain("BETTER_AUTH_URL");
    expect(message).toContain("BETTER_AUTH_SECRET");
    expect(message).not.toContain(marker);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const resolved = await (typeof viteConfig === "function"
    ? viteConfig({ command: "build", mode: "production", isSsrBuild: false, isPreview: false })
    : viteConfig);
  expect(resolved.server).toEqual({ host: "127.0.0.1", cors: false });
  expect(resolved.preview).toEqual({ host: "127.0.0.1", cors: false });
});

test("only the API loads Resend settings and rejects invalid values without logging the key", async () => {
  const key = crypto.randomUUID();
  const from = "accounts@example.invalid";
  const dir = mkdtempSync(join(tmpdir(), "kipivo-resend-env-"));
  try {
    writeFileSync(
      join(dir, ".env"),
      [
        `DATABASE_URL=${database}`,
        "BETTER_AUTH_URL=http://127.0.0.1:3001",
        `BETTER_AUTH_SECRET=${crypto.randomUUID()}`,
        `RESEND_API_KEY=${key}`,
        `RESEND_FROM=${from}`,
        "RESEND_API_KEY_EXTRA=ignored",
      ].join("\n"),
    );
    const env: Record<string, string | undefined> = {};
    loadApiServeEnv("development", dir, env);
    expect(env.RESEND_API_KEY === key).toBe(true);
    expect(env.RESEND_FROM).toBe(from);
    expect(env.RESEND_API_KEY_EXTRA).toBeUndefined();
    expect(() => loadApiServeEnv("development", dir, { RESEND_FROM: "invalid" })).toThrow(
      "RESEND_FROM",
    );
    expect(() => loadApiServeEnv("development", dir, { RESEND_API_KEY: "" })).toThrow(
      "RESEND_API_KEY",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  vi.stubEnv("RESEND_API_KEY", key);
  vi.stubEnv("RESEND_FROM", from);
  const { apiEnv, emailEnv } = await import("./env");
  expect(emailEnv.provider === "resend" && emailEnv.apiKey === key).toBe(true);
  expect(emailEnv.provider !== "disabled" && emailEnv.from).toBe(from);
  expect("RESEND_API_KEY" in apiEnv).toBe(false);
});
