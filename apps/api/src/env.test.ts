import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnv } from "vite";
import { test, vi } from "vitest";
import { apiEnvKeys, loadApiEnv, loadDevAuth } from "./env.js";

const required = {
  DATABASE_URL: "postgresql://localhost/kipivo",
  BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
  BETTER_AUTH_URL: "https://app.example.com",
};

test("production settings require an explicit origin, secret and PostgreSQL database", () => {
  for (const key of Object.keys(required)) {
    assert.throws(() => loadApiEnv({ ...required, [key]: undefined }), new RegExp(key));
  }
  assert.throws(() => loadApiEnv({ ...required, DATABASE_URL: "file:local.db" }), /DATABASE_URL/);
  assert.throws(
    () => loadApiEnv({ ...required, BETTER_AUTH_SECRET: "short" }),
    /BETTER_AUTH_SECRET/,
  );
});

test("only HTTPS and loopback HTTP origins are valid", () => {
  for (const url of [
    "http://unrelated.example",
    "https://app.example.com/api",
    "https://user@app.example.com",
    "https://app.example.com/?query",
    "https://app.example.com/#fragment",
  ]) {
    assert.throws(() => loadApiEnv({ ...required, BETTER_AUTH_URL: url }), /BETTER_AUTH_URL/);
  }
  for (const url of [required.BETTER_AUTH_URL, "http://localhost:3100", "http://127.0.0.1:3100"]) {
    assert.equal(loadApiEnv({ ...required, BETTER_AUTH_URL: url + "/" }).BETTER_AUTH_URL, url);
  }
  assert.equal(
    loadApiEnv({ ...required, BETTER_AUTH_URL: "https://APP.example.com:443" }).BETTER_AUTH_URL,
    required.BETTER_AUTH_URL,
  );
});

test("local development gets a fresh secret and can override the web origin", () => {
  const first = loadDevAuth({});
  const second = loadDevAuth({ BETTER_AUTH_URL: "http://localhost:4010" });
  assert.equal(first.BETTER_AUTH_URL, "http://127.0.0.1:3100");
  assert.equal(second.BETTER_AUTH_URL, "http://localhost:4010");
  assert.ok(first.BETTER_AUTH_SECRET.length >= 32);
  assert.ok(first.BETTER_AUTH_SECRET !== second.BETTER_AUTH_SECRET);
});

test("Vite loads OAuth and both mailer configurations and honors explicit empty overrides", ({
  onTestFinished,
}) => {
  const directory = mkdtempSync(join(tmpdir(), "kipivo-env-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  for (const key of apiEnvKeys) vi.stubEnv(key, undefined);
  const load = () => loadDevAuth(loadEnv("development", directory, apiEnvKeys));
  const file = join(directory, ".env");
  writeFileSync(
    file,
    [
      "GITHUB_CLIENT_ID=github",
      "GITHUB_CLIENT_SECRET=example",
      "GOOGLE_CLIENT_ID=google",
      "GOOGLE_CLIENT_SECRET=example",
      "AUTH_EMAIL_WEBHOOK_URL=http://localhost:4000/send",
      "AUTH_EMAIL_WEBHOOK_SECRET=example",
    ].join("\n"),
  );
  const env = load();
  assert.deepEqual(Object.keys(env.socialProviders), ["github", "google"]);
  assert.ok(env.mailer?.kind === "webhook" && env.mailer.secret);
  vi.stubEnv("GITHUB_CLIENT_ID", "");
  vi.stubEnv("GITHUB_CLIENT_SECRET", "");
  assert.deepEqual(Object.keys(load().socialProviders), ["google"]);
  writeFileSync(file, "RESEND_API_KEY=example\nAUTH_EMAIL_FROM=sender@example.test");
  assert.equal(load().mailer?.kind, "resend");
});

test("only loopback is trusted by default and overrides replace the list", () => {
  const local = loadApiEnv(required).API_TRUSTED_PROXY_IPS;
  assert.equal(local.check("127.0.0.1"), true);
  assert.equal(local.check("::1", "ipv6"), true);
  assert.equal(local.check("192.0.2.10"), false);
  const custom = loadDevAuth({ API_TRUSTED_PROXY_IPS: "192.0.2.10" }).API_TRUSTED_PROXY_IPS;
  assert.equal(custom.check("127.0.0.1"), false);
  assert.equal(custom.check("192.0.2.10"), true);
  const none = loadApiEnv({ ...required, API_TRUSTED_PROXY_IPS: "none" }).API_TRUSTED_PROXY_IPS;
  assert.equal(none.check("127.0.0.1"), false);
  assert.equal(none.check("::1", "ipv6"), false);
  assert.throws(
    () => loadApiEnv({ ...required, API_TRUSTED_PROXY_IPS: "*" }),
    /API_TRUSTED_PROXY_IPS/,
  );
});

test("optional OAuth providers and email transports validate pairs and reject conflicts", () => {
  const baseline = loadApiEnv(required);
  assert.deepEqual(baseline.socialProviders, {});
  assert.equal(baseline.mailer, undefined);

  assert.throws(
    () => loadApiEnv({ ...required, GITHUB_CLIENT_ID: "gh-id" }),
    /GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET/,
  );
  assert.throws(
    () => loadApiEnv({ ...required, GOOGLE_CLIENT_SECRET: "g-secret" }),
    /GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/,
  );
  const social = loadApiEnv({
    ...required,
    GITHUB_CLIENT_ID: "gh-id",
    GITHUB_CLIENT_SECRET: "gh-secret",
    GOOGLE_CLIENT_ID: "g-id",
    GOOGLE_CLIENT_SECRET: "g-secret",
  });
  assert.deepEqual(social.socialProviders, {
    github: { clientId: "gh-id", clientSecret: "gh-secret" },
    google: { clientId: "g-id", clientSecret: "g-secret" },
  });

  assert.throws(
    () => loadApiEnv({ ...required, RESEND_API_KEY: "re_test" }),
    /RESEND_API_KEY and AUTH_EMAIL_FROM/,
  );
  assert.throws(
    () => loadApiEnv({ ...required, AUTH_EMAIL_FROM: "not-an-email" }),
    /AUTH_EMAIL_FROM/,
  );
  assert.throws(
    () => loadApiEnv({ ...required, AUTH_EMAIL_WEBHOOK_SECRET: "secret" }),
    /AUTH_EMAIL_WEBHOOK_SECRET/,
  );
  assert.throws(
    () => loadApiEnv({ ...required, AUTH_EMAIL_WEBHOOK_URL: "http://mail.example.com/hook" }),
    /AUTH_EMAIL_WEBHOOK_URL/,
  );
  assert.throws(
    () =>
      loadApiEnv({
        ...required,
        RESEND_API_KEY: "re_test",
        AUTH_EMAIL_FROM: "Kipivo <noreply@example.com>",
        AUTH_EMAIL_WEBHOOK_URL: "https://mail.example.com/hook",
      }),
    /not both/,
  );

  const resend = loadApiEnv({
    ...required,
    RESEND_API_KEY: "re_test",
    AUTH_EMAIL_FROM: "Kipivo <noreply@example.com>",
  });
  assert.deepEqual(resend.mailer, {
    kind: "resend",
    apiKey: "re_test",
    from: "Kipivo <noreply@example.com>",
  });

  const webhook = loadDevAuth({
    AUTH_EMAIL_WEBHOOK_URL: "http://127.0.0.1:4399/mail",
    AUTH_EMAIL_WEBHOOK_SECRET: "hook-secret",
  });
  assert.deepEqual(webhook.mailer, {
    kind: "webhook",
    url: "http://127.0.0.1:4399/mail",
    secret: "hook-secret",
  });

  const relaySecret = randomBytes(32).toString("base64url");
  assert.throws(
    () => loadApiEnv({ ...required, RELAY_URL: "wss://relay.example.com" }),
    /RELAY_URL and RELAY_TICKET_SECRET/,
  );
  assert.throws(
    () => loadApiEnv({ ...required, RELAY_TICKET_SECRET: relaySecret }),
    /RELAY_URL and RELAY_TICKET_SECRET/,
  );
  assert.throws(
    () =>
      loadApiEnv({
        ...required,
        RELAY_URL: "ws://relay.example.com",
        RELAY_TICKET_SECRET: relaySecret,
      }),
    /RELAY_URL/,
  );
  assert.deepEqual(
    loadApiEnv({
      ...required,
      RELAY_URL: "wss://relay.example.com/",
      RELAY_TICKET_SECRET: relaySecret,
    }).relay,
    { url: "wss://relay.example.com", ticketSecret: relaySecret },
  );
});
