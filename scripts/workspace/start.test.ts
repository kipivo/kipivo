import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { loadServiceFile } from "./start.js";

for (const [name, allowed] of [
  [
    "web",
    [
      "APP_URL",
      "API_URL",
      "WEB_TRUSTED_PROXY_IPS",
      "BETTER_AUTH_URL",
      "API_UPSTREAM_URL",
      "WEB_PORT",
      "API_PORT",
    ],
  ],
  [
    "api",
    [
      "APP_URL",
      "API_URL",
      "BETTER_AUTH_URL",
      "API_UPSTREAM_URL",
      "WEB_PORT",
      "API_PORT",
      "RELAY_URL",
      "RELAY_PORT",
      "RELAY_TICKET_SECRET",
      "DATABASE_URL",
      "BETTER_AUTH_SECRET",
      "CREDENTIALS_KEY",
      "WEB_SEARCH_ENABLED",
    ],
  ],
  ["relay", ["RELAY_URL", "RELAY_TICKET_SECRET", "RELAY_PORT"]],
  ["docs", ["DOCS_PORT"]],
] as const) {
  test(`${name} reads only its checkout settings and preserves shell overrides`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "kipivo-checkout-"));
    t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, ".env");
    const entries = {
      APP_URL: "http://127.0.0.1:4100",
      API_URL: "http://127.0.0.1:4101",
      BETTER_AUTH_URL: "http://127.0.0.1:4100",
      API_UPSTREAM_URL: "http://127.0.0.1:4101",
      WEB_PORT: "4100",
      API_PORT: "4101",
      RELAY_PORT: "4102",
      WEB_TRUSTED_PROXY_IPS: "none",
      RELAY_URL: "ws://127.0.0.1:4102",
      RELAY_TICKET_SECRET: "fixture",
      DOCS_PORT: "4200",
      DATABASE_URL: "private",
      WEB_SEARCH_ENABLED: "false",
      UNRELATED_FAKE_TOKEN: "unrelated",
      API_URL_EXTRA: "prefix is not enough",
      BETTER_AUTH_SECRET: "private",
      CREDENTIALS_KEY: "private",
    };
    const lines = Object.entries(entries).map(([key, value]) => `${key}=${value}`);
    writeFileSync(file, lines.join("\n"));
    for (const key of Object.keys(entries)) vi.stubEnv(key, undefined);
    loadServiceFile(name, file);
    for (const [key, value] of Object.entries(entries)) {
      assert.equal(process.env[key], allowed.some((item) => item === key) ? value : undefined);
    }
    vi.stubEnv(allowed[0], "shell");
    loadServiceFile(name, file);
    assert.equal(process.env[allowed[0]], "shell");
  });
}
