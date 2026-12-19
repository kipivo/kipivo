import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import type { ApiClient } from "@kipivo/contract/api";
import { createTestDatabase } from "@kipivo/db/testing";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createApi } from "./app.ts";

const origin = "http://127.0.0.1:3100";

function sessionCookie(response: Response) {
  const header = response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("kipivo.session_token="));
  assert.ok(header && header.toLowerCase().includes("httponly"));
  return header.slice(0, header.indexOf(";"));
}

test("Better Auth and the oRPC client share a database-backed session", async (t) => {
  const database = await createTestDatabase();
  t.after(() => database.close());
  const api = createApi(database.db, {
    baseURL: origin,
    secret: randomBytes(32).toString("base64url"),
  });

  function post(path: string, data: object, cookie = "") {
    return api(
      new Request(origin + "/api/auth/" + path, {
        method: "POST",
        headers: { origin, "content-type": "application/json", cookie },
        body: JSON.stringify(data),
      }),
    );
  }

  function rpc(cookie = "") {
    return createORPCClient<ApiClient>(
      new RPCLink({
        origin,
        url: "/api/rpc",
        headers: { origin, cookie },
        fetch: async (url, init) => api(new Request(url, init)),
      }),
    );
  }

  await t.test("the health check and anonymous session work without credentials", async () => {
    const health = await api(new Request(origin + "/api/health"));
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
    assert.equal(await rpc().me(), null);
  });

  await t.test("auth and RPC reject missing or unrelated origins", async () => {
    for (const path of ["/api/auth/sign-up/email", "/api/rpc/me"]) {
      for (const badOrigin of ["", "https://unrelated.example"]) {
        const headers = new Headers();
        if (badOrigin) headers.set("origin", badOrigin);
        const response = await api(new Request(origin + path, { method: "POST", headers }));
        assert.equal(response.status, 403);
      }
    }
  });

  const name = "Ada";
  const email = "ada@example.com";
  const password = randomBytes(24).toString("base64url");
  const signUp = await post("sign-up/email", { name, email, password });
  assert.equal(signUp.status, 200);
  assert.equal(signUp.headers.get("cache-control"), "no-store");
  const cookie = sessionCookie(signUp);
  const session = rpc(cookie);
  const viewer = await session.me();
  assert.ok(viewer?.id);
  assert.deepEqual(viewer, { id: viewer.id, name, email });

  await t.test("RPC forwards Better Auth's renewed session cookie", async () => {
    await database.exec(`UPDATE "session" SET expires_at = NOW() + INTERVAL '1 day'`);
    const refresh = await api(
      new Request(origin + "/api/rpc/me", { method: "POST", headers: { origin, cookie } }),
    );
    assert.equal(refresh.status, 200);
    assert.equal(refresh.headers.get("cache-control"), "no-store");
    sessionCookie(refresh);
  });

  const signOut = await post("sign-out", {}, cookie);
  assert.equal(signOut.status, 200);
  assert.equal(await session.me(), null, "signing out must revoke the previous cookie");

  const wrong = await post("sign-in/email", { email, password: password + "!" });
  assert.equal(wrong.status, 401);

  const signIn = await post("sign-in/email", { email, password });
  assert.equal(signIn.status, 200);
  assert.deepEqual(await rpc(sessionCookie(signIn)).me(), viewer);
});
