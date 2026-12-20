import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { loadApiEnv, loadDevAuth } from "./env.ts";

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
