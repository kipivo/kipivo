import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serviceKeys } from "@kipivo/config/env";
import { test, vi, type TestContext } from "vitest";
import { diagnoseEnv, formatEnv } from "./doctor-env.js";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "kipivo-env-"));
  t.onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });
  for (const name of ["web", "api", "docs", "relay"] as const) {
    for (const key of serviceKeys(name)) vi.stubEnv(key, undefined);
  }
  return root;
}

const settings = {
  APP_URL: "https://example.test",
  DATABASE_URL: "postgresql://test:fixture-password@localhost/db",
  BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
  CREDENTIALS_KEY: randomBytes(32).toString("base64url"),
};

test("env diagnostics respect file order, process overrides and the development database", (t) => {
  const root = fixture(t);
  writeFileSync(join(root, ".env"), "WEB_PORT=4567\nRELAY_PORT=4444\nDOCS_PORT=4100\n");
  writeFileSync(
    join(root, ".env.development.local"),
    "WEB_PORT=bad\nRELAY_PORT=4445\nDOCS_PORT=5100",
  );
  const report = diagnoseEnv({ root, env: { WEB_PORT: "4999" } });
  assert.equal(report.ok, true);
  const field = (name: string, key: string) =>
    report.services.find((s) => s.name === name)?.fields.find((f) => f.key === key);
  assert.equal(field("web", "WEB_PORT")?.overridden, true);
  assert.equal(field("web", "WEB_PORT")?.source, "environment");
  assert.equal(field("docs", "DOCS_PORT")?.source, ".env.development.local");
  assert.equal(field("relay", "RELAY_PORT")?.source, ".env");
  assert.equal(field("api", "RELAY_PORT")?.source, ".env.development.local");
  assert.equal(field("api", "DATABASE_URL")?.status, "temporary");
  assert.equal(field("docs", "DATABASE_URL"), undefined);
  assert.equal(diagnoseEnv({ root, service: "web", env: {} }).ok, false);
});

test("production cannot fall back to checkout secrets, including during a key rename", (t) => {
  const root = fixture(t);
  writeFileSync(join(root, ".env"), "CREDENTIALS_KEY=" + settings.CREDENTIALS_KEY);
  const validate = (env: NodeJS.ProcessEnv) =>
    diagnoseEnv({ root, env, production: true, service: "api" });
  const { CREDENTIALS_KEY, ...rest } = settings;
  assert.equal(validate(settings).ok, true);
  assert.match(formatEnv(validate(rest)), /CREDENTIALS_KEY missing/);
  assert.equal(validate({ ...rest, KIPIVO_CREDENTIALS_KEY: CREDENTIALS_KEY }).ok, true);
  assert.match(formatEnv(validate({ ...settings, KIPIVO_CREDENTIALS_KEY: "other" })), /conflict/);
  assert.equal(diagnoseEnv({ root, env: {}, service: "relay", production: true }).ok, false);
  assert.throws(() => diagnoseEnv({ root, service: "__proto__" }), /Expected/);
});

test("neither output format exposes supplied settings or error contents", () => {
  for (const extra of [
    { GITHUB_CLIENT_SECRET: "sensitive-fixture" },
    { API_TRUSTED_PROXY_IPS: "sensitive-fixture" },
    { APP_URL: "https://sensitive-fixture@host.test/" },
    { AUTH_EMAIL_WEBHOOK_SECRET: "sensitive-fixture" },
    { WEB_SEARCH_ENABLED: "sensitive-fixture" },
    { RELAY_TICKET_SECRET: settings.BETTER_AUTH_SECRET },
    { PORT: "-1" },
  ]) {
    const report = diagnoseEnv({
      production: true,
      service: "api",
      env: { ...settings, ...extra },
    });
    assert.equal(report.ok, false);
    const text = JSON.stringify(report) + formatEnv(report);
    for (const forbidden of [...Object.values(settings), "sensitive-fixture", "fixture-password"]) {
      assert.equal(text.includes(forbidden), false);
    }
  }
});

test("diagnostics identify the effective listener and report structured cross-field failures", () => {
  for (const service of ["api", "web", "docs", "relay"] as const) {
    const env = {
      ...settings,
      RELAY_TICKET_SECRET: settings.BETTER_AUTH_SECRET,
      RELAY_URL: "wss://example.test",
      PORT: "bad-port",
    };
    const report = diagnoseEnv({ production: true, service, env }).services[0];
    assert.ok(report);
    assert.deepEqual(report.issues, ["PORT invalid"]);
    assert.equal(report.fields.find((field) => field.key === "PORT")?.status, "invalid");
    assert.equal(report.ok, false);
  }
  for (const [extra, issue] of [
    [{ NITRO_PORT: "0" }, "NITRO_PORT invalid"],
    [{ API_PORT: "123xyz" }, "API_PORT invalid"],
    [{ GITHUB_CLIENT_ID: "fixture" }, "GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET incomplete"],
    [{ APP_URL: "https://untrusted.example/path" }, "APP_URL invalid"],
    [{ KIPIVO_CREDENTIALS_KEY: "invalid" }, "KIPIVO_CREDENTIALS_KEY + CREDENTIALS_KEY conflict"],
  ] as const) {
    const report = diagnoseEnv({ service: "api", production: true, env: { ...settings, ...extra } })
      .services[0];
    assert.ok(report);
    assert.deepEqual(report.issues, [issue]);
    assert.ok(report.fields.some((field) => field.status === issue.split(" ").at(-1)));
  }
});
