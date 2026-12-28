import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "vitest";
import { databaseEnv } from "./database.js";
import {
  applyServiceEnv,
  loadApiEnv,
  readApiSettings,
  serviceKeys,
  servicePresets,
} from "./env.js";

const required = {
  APP_URL: "https://app.example.test",
  BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
  CREDENTIALS_KEY: randomBytes(32).toString("base64url"),
  DATABASE_URL: "postgresql://localhost/fixture",
};

test("composed server presets supply the exact checkout keys and keep private scopes separate", () => {
  const { web, api, relay } = servicePresets;
  assert.equal(api.server.DATABASE_URL, databaseEnv.server.DATABASE_URL);
  assert.equal(api.server.API_URL, web.server.API_URL);
  assert.equal(api.server.RELAY_TICKET_SECRET, relay.server.RELAY_TICKET_SECRET);
  assert.equal(web.server.APP_URL.safeParse(undefined).success, true);
  assert.equal(api.server.APP_URL.safeParse(undefined).success, false);
  const saved = {
    ...required,
    API_URL: "http://localhost:4401",
    API_URL_EXTRA: "bad",
    PORT: "8080",
  };
  for (const name of ["web", "docs", "relay"] as const) {
    const target: NodeJS.ProcessEnv = {};
    applyServiceEnv(name, target, saved);
    assert.deepEqual(Object.keys(target).sort(), name === "web" ? ["API_URL", "APP_URL"] : []);
    assert.ok(!serviceKeys(name).includes("WEB_SEARCH_ENABLED"));
  }
  const target = { DATABASE_URL: "" };
  applyServiceEnv("api", target, saved);
  assert.equal(target.DATABASE_URL, "");
});

test("development and production agree on the web search switch and fail on unknown settings", () => {
  for (const enabled of [undefined, "true", "false", "maybe"]) {
    const raw = { ...required, WEB_SEARCH_ENABLED: enabled };
    for (const load of [() => loadApiEnv(raw), () => readApiSettings(raw, () => assert.fail())]) {
      if (enabled === "maybe") assert.throws(load, /WEB_SEARCH_ENABLED/);
      else assert.equal(load().WEB_SEARCH_ENABLED, enabled !== "false");
    }
  }
  assert.throws(
    () => loadApiEnv({ ...required, WEB_SEARCH_ENABLED: "false", CREDENTIALS_KEY: undefined }),
    /CREDENTIALS_KEY/,
  );
});
