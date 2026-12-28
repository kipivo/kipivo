import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRpcClient } from "@kipivo/rpc/client";
import { vi } from "vitest";
import { createApi } from "./app.js";
import { databaseTest } from "./test-support/database.js";

const origin = "http://127.0.0.1:3100";

function sessionCookie(response: Response) {
  const header = response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("kipivo.session_token="));
  assert.ok(header);
  return header.slice(0, header.indexOf(";"));
}

const test = databaseTest.extend("client", ({ database }) => {
  const api = createApi(database.db, {
    baseURL: origin,
    secret: randomBytes(32).toString("base64url"),
    credentialEncryptionKey: randomBytes(32).toString("base64url"),
  });
  const rpc = (cookie = "") =>
    createRpcClient({
      origin,
      headers: { origin, ...(cookie ? { cookie } : {}) },
      fetch: async (url, init) => api(new Request(url, init)),
    });
  return { api, rpc };
});

test("credentials API never returns the submitted key", async ({ client: { api, rpc } }) => {
  assert.equal((await rpc().capabilities()).webSearch, true);
  await assert.rejects(() => rpc().credentials.list(), { code: "UNAUTHORIZED" });
  const secret = randomBytes(24).toString("base64url");
  const signUp = await api(
    new Request(origin + "/api/auth/sign-up/email", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ name: "Ada", email: "ada@example.test", password: secret }),
    }),
  );
  assert.equal(signUp.status, 200);
  const cookie = sessionCookie(signUp);
  const client = rpc(cookie);
  assert.deepEqual(await client.credentials.list(), []);
  const key = "sk-" + randomBytes(24).toString("base64url");
  const saved = await client.credentials.set({
    provider: "deepseek",
    purpose: "web-search",
    key,
  });
  assert.equal(saved.hasKey, true);
  assert.equal(saved.keyHint, key.slice(-4));
  assert.equal(JSON.stringify(saved).includes(key), false);
  assert.deepEqual(await client.credentials.list(), [saved]);
  assert.deepEqual(
    await client.credentials.remove({ provider: "deepseek", purpose: "web-search" }),
    { provider: "deepseek", purpose: "web-search", status: true },
  );
  assert.deepEqual(await client.credentials.list(), []);
});

test("web search decrypts the credential only inside the API request", async ({
  client: { api, rpc },
}) => {
  const secret = randomBytes(24).toString("base64url");
  const signUp = await api(
    new Request(origin + "/api/auth/sign-up/email", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ name: "Ada", email: "web@example.test", password: secret }),
    }),
  );
  const client = rpc(sessionCookie(signUp));
  const key = "sk-" + randomBytes(24).toString("base64url");
  await client.credentials.set({ provider: "deepseek", purpose: "web-search", key });
  let authorization = "";
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), "https://api.deepseek.com/v1/tools/search");
    authorization = new Headers(init?.headers).get("authorization") ?? "";
    return new Response(
      JSON.stringify({
        type: "text",
        results: [
          {
            title: "DeepSeek",
            url: "https://www.deepseek.com/",
            snippet: "A short result",
            summary: "A bounded summary",
            site_name: "DeepSeek",
            date: null,
            authority: 4,
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
  try {
    const result = await client.webSearch.search({ query: "DeepSeek", count: 1 });
    assert.equal(authorization, `Bearer ${key}`);
    assert.deepEqual(result.results[0]?.url, "https://www.deepseek.com/");
    assert.equal(JSON.stringify(result).includes(key), false);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("disabling search blocks credential changes and model calls even for a signed-in user", async ({
  database,
}) => {
  const key = randomBytes(32).toString("base64url");
  const api = createApi(database.db, {
    baseURL: origin,
    secret: randomBytes(32).toString("base64url"),
    credentialEncryptionKey: key,
    webSearchEnabled: false,
  });
  const signUp = await api(
    new Request(origin + "/api/auth/sign-up/email", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Ada",
        email: "disabled@example.test",
        password: randomBytes(24).toString("base64url"),
      }),
    }),
  );
  const client = createRpcClient({
    origin,
    headers: { origin, cookie: sessionCookie(signUp) },
    fetch: async (url, init) => api(new Request(url, init)),
  });
  assert.equal((await client.capabilities()).webSearch, false);
  await assert.rejects(() => client.credentials.list(), { code: "SERVICE_UNAVAILABLE" });
  await assert.rejects(
    () => client.credentials.set({ provider: "deepseek", purpose: "web-search", key }),
    { code: "SERVICE_UNAVAILABLE" },
  );
  await assert.rejects(
    () => client.credentials.remove({ provider: "deepseek", purpose: "web-search" }),
    { code: "SERVICE_UNAVAILABLE" },
  );
  await assert.rejects(() => client.webSearch.search({ query: "fixture", count: 1 }), {
    code: "SERVICE_UNAVAILABLE",
  });
});
