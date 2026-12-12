import assert from "node:assert/strict";
import test from "node:test";
import { EnvError } from "@voidmix/env";
import { DEFAULT_ALLOWED_ORIGINS, loadApiEnv } from "./env.js";

test("blank variables use local defaults and explicit input stays isolated", () => {
  const local = loadApiEnv({ PORT: " ", DATABASE_URL: "", RESEND_API_KEY: "  " });
  assert.equal(local.port, 3001);
  assert.equal(local.authBaseUrl, "http://127.0.0.1:3001");
  assert.deepEqual(local.allowedOrigins, DEFAULT_ALLOWED_ORIGINS);
  assert.equal(local.databaseUrl, null);
  assert.equal(local.autoMigrate, false);
  assert.equal(local.resetCanarySchema, false);
  assert.equal(local.emailConfigured, false);
});

test("typed API settings retain database defaults and normalize origins", () => {
  const config = {
    PORT: "4100",
    DATABASE_URL: "postgresql://localhost/kipivo",
    DATABASE_MAX_CONNECTIONS: "7",
    ALLOWED_ORIGINS: " https://example.org/, tauri://localhost ",
    APP_WEB_ORIGIN: "https://example.org/",
    COOKIE_SECURE: "true",
  };
  const api = loadApiEnv(config);
  assert.equal(api.port, 4100);
  assert.equal(api.databaseMaxConnections, 7);
  assert.equal(api.autoMigrate, true);
  assert.equal(api.cookieSecure, true);
  assert.deepEqual(api.allowedOrigins, ["https://example.org", "tauri://localhost"]);
  assert.equal(api.appWebOrigin, "https://example.org");
  assert.equal(loadApiEnv({ ...config, AUTO_MIGRATE: "false" }).autoMigrate, false);
  assert.equal(loadApiEnv({ RESET_CANARY_SCHEMA: "true" }).resetCanarySchema, true);
});

test("production safeguards apply regardless of NODE_ENV casing", () => {
  assert.throws(() => loadApiEnv({ NODE_ENV: "Production" }), /AUTH_SECRET/);
  assert.throws(
    () => loadApiEnv({ NODE_ENV: "PRODUCTION", ALLOW_DEV_TOKEN_PREVIEW: "true" }),
    /forbidden when NODE_ENV=production/,
  );
});

test("only an omitted migration flag inherits the database default", () => {
  const db = { DATABASE_URL: "postgres:///kipivo", RESET_CANARY_SCHEMA: "true" };
  assert.equal(loadApiEnv(db).autoMigrate, true);
  assert.equal(loadApiEnv({ ...db, AUTO_MIGRATE: "true" }).autoMigrate, true);
  for (const value of ["false", "", "  "]) {
    assert.equal(loadApiEnv({ ...db, AUTO_MIGRATE: value }).autoMigrate, false);
  }
});

test("invalid API settings report field names without disclosing input", () => {
  for (const [key, value] of [
    ["PORT", "3001abc"],
    ["PORT", "65536"],
    ["DATABASE_MAX_CONNECTIONS", "0"],
    ["DATABASE_URL", "mysql://private-marker@localhost/db"],
    ["DATABASE_URL", "postgres:private-marker"],
    ["DATABASE_URL", "postgresql://"],
    ["COOKIE_SECURE", "unknown"],
    ["AUTO_MIGRATE", "wrong"],
    ["AUTO_MIGRATE", "yes"],
    ["AUTO_MIGRATE", "1"],
    ["RESET_CANARY_SCHEMA", "yes"],
    ["RESET_CANARY_SCHEMA", "TRUE"],
    ["ALLOW_DEV_TOKEN_PREVIEW", "1"],
    ["AUTH_BASE_URL", "invalid-private-marker"],
    ["AUTH_BASE_URL", "https://private-marker@example.org"],
    ["APP_WEB_ORIGIN", "https://example.org/private-marker"],
    ["ALLOWED_ORIGINS", "https://example.org,invalid-private-marker"],
  ] as const) {
    assert.throws(
      () => loadApiEnv({ [key]: value }),
      (error) =>
        error instanceof EnvError &&
        error.message.includes(key) &&
        !error.message.includes("private-marker"),
      key,
    );
  }
});
