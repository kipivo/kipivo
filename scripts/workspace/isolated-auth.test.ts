import assert from "node:assert/strict";
import { test, vi } from "vitest";
import isolatedAuth from "./isolated-auth.json" with { type: "json" };

for (const production of [false, true]) {
  test(`Playwright isolates ${production ? "built" : "development"} servers from account integrations`, async () => {
    const database = production ? "postgresql://127.0.0.1/disposable" : undefined;
    for (const key of Object.keys(isolatedAuth)) vi.stubEnv(key, "unused");
    vi.stubEnv("E2E_DATABASE_URL", database);
    vi.stubEnv("APP_URL", "https://unused.example.test");
    vi.stubEnv("API_URL", "https://unused.example.test");
    vi.stubEnv("BETTER_AUTH_SECRET", "unused");
    vi.stubEnv("CREDENTIALS_KEY", Buffer.alloc(32).toString("base64url"));
    vi.resetModules();
    const { default: config } = await import("../../playwright.config.js");
    assert(Array.isArray(config.webServer));
    assert.equal(config.webServer.length, 2);
    for (const { env, url } of config.webServer) {
      assert(env && url);
      assert.equal(env.WEB_TRUSTED_PROXY_IPS, "none");
      assert.equal(env.API_TRUSTED_PROXY_IPS, "127.0.0.1,::1");
      const api = url.endsWith("/api/ready");
      assert.equal(env.WEB_SEARCH_ENABLED, "true");
      assert.equal(env.APP_URL, "http://127.0.0.1:4310");
      assert.equal(env.API_URL, "http://127.0.0.1:4311");
      assert.equal(env.PORT, new URL(url).port);
      assert.equal(env.E2E_DATABASE_URL, "");
      assert.equal(env.KIPIVO_CREDENTIALS_KEY, "");
      assert.equal(env.KIPIVO_E2E_DATABASE_URL, "");
      assert.equal(env.DATABASE_URL, api ? (database ?? "") : "");
      assert.equal(Boolean(env.BETTER_AUTH_SECRET), api);
      if (api) {
        const key = env.CREDENTIALS_KEY;
        assert.ok(key && Buffer.from(key, "base64url").length === 32);
        assert.ok(key !== process.env.CREDENTIALS_KEY);
        assert.ok(key !== env.BETTER_AUTH_SECRET);
      } else {
        assert.equal(env.CREDENTIALS_KEY, "");
      }
      for (const key of [
        "BETTER_AUTH_URL",
        "API_UPSTREAM_URL",
        "RELAY_URL",
        "RELAY_TICKET_SECRET",
        "GITHUB_CLIENT_ID",
        "GITHUB_CLIENT_SECRET",
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "RESEND_API_KEY",
        "AUTH_EMAIL_FROM",
        "AUTH_EMAIL_WEBHOOK_URL",
        "AUTH_EMAIL_WEBHOOK_SECRET",
      ]) {
        assert.equal(env[key], "");
      }
    }
  });
}
