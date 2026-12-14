import { afterAll, expect, test } from "vitest";
import { openDatabase } from "@kipivo/db";
import { createTestDatabase, readTestDatabaseUrl } from "@kipivo/db/testing";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createApi } from "./app";
import type { ApiClient } from "./rpc";

const origin = "http://127.0.0.1:3001";
const testURL = readTestDatabaseUrl();
const client = testURL ? openDatabase(testURL) : await createTestDatabase();
afterAll(() => client.close());

const secret = crypto.randomUUID();
const api = createApi(client.db, origin, secret);

function request(path: string, body?: object, cookie = "", from = origin) {
  const headers = new Headers({ origin: from });
  if (body) headers.set("content-type", "application/json");
  if (cookie) headers.set("cookie", cookie);
  return api(
    new Request(`${origin}/api/auth/${path}`, {
      method: body ? "POST" : "GET",
      headers,
      body: JSON.stringify(body),
    }),
  );
}

function rpcClient(cookie = ""): ApiClient {
  const link = new RPCLink({
    origin,
    url: "/api/rpc",
    headers: cookie ? { cookie } : {},
    fetch: async (url, init) => api(new Request(url, init)),
  });
  return createORPCClient(link);
}

async function expectUnauthorized(rpc: ApiClient) {
  await expect(rpc.me()).rejects.toMatchObject({
    code: "UNAUTHORIZED",
    cause: { response: { status: 401 } },
  });
}

function cookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .join("; ");
}

test("Hono serves health and keeps unknown routes out of auth and RPC", async () => {
  const health = await api(new Request(`${origin}/api/health`));
  expect(health.status).toBe(200);
  expect(await health.json()).toEqual({ ok: true });
  for (const path of [
    "/",
    "/api/rpc/unknown",
    "/api/rpc-other/me",
    "/api/auth-other/get-session",
  ]) {
    const response = await api(new Request(origin + path, { method: "POST" }));
    expect(response.status).toBe(404);
  }
});

test("RPC requires a valid Better Auth session", async () => {
  await expectUnauthorized(rpcClient());
});

test("rejects missing credentials and insecure public origins", () => {
  expect(() => openDatabase(undefined)).toThrow("DATABASE_URL");
  expect(() => createApi(client.db, origin, undefined)).toThrow("BETTER_AUTH_SECRET");
  expect(() => createApi(client.db, undefined, secret)).toThrow("BETTER_AUTH_URL");
  expect(() => createApi(client.db, origin, "too short")).toThrow("BETTER_AUTH_SECRET");
  expect(() => createApi(client.db, "http://example.com", secret)).toThrow("BETTER_AUTH_URL");
});

test("email sign-up, password sign-in and session revocation", async () => {
  const email = `${crypto.randomUUID()}@example.com`;
  const credentials = { email, password: crypto.randomUUID() };
  const signup = await request("sign-up/email", { ...credentials, name: "Test" });
  expect(signup.ok).toBe(true);
  const initialCookie = cookies(signup);
  expect(initialCookie.length).toBeGreaterThan(0);
  expect((await request("sign-out", {}, initialCookie)).ok).toBe(true);
  const invalid = await request("sign-in/email", { email, password: crypto.randomUUID() });
  expect(invalid.status).toBe(401);
  const login = await request("sign-in/email", credentials);
  expect(login.ok).toBe(true);
  const cookie = cookies(login);
  expect(cookie.length).toBeGreaterThan(0);
  const session = await request("get-session", undefined, cookie);
  expect((await session.json()).user.email).toBe(email);
  const rpc = rpcClient(cookie);
  const me = await rpc.me();
  expect(me).toEqual({ id: expect.any(String), name: "Test", email });
  const crossOrigin = await request("sign-out", {}, cookie, "https://untrusted.example");
  expect(crossOrigin.status).toBe(403);
  const active = await request("get-session", undefined, cookie);
  expect((await active.json()).user.email).toBe(email);
  expect((await request("sign-out", {}, cookie)).ok).toBe(true);
  const loggedOut = await request("get-session", undefined, cookie);
  expect(await loggedOut.json()).toBeNull();
  await expectUnauthorized(rpc);
});
