import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { contract, type ApiClient } from "@kipivo/contract/api";
import { createORPCClient } from "@orpc/client";
import type { JsonifiedClient } from "@orpc/openapi";
import { OpenAPILink } from "@orpc/openapi/fetch";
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

const test = databaseTest.extend("rest", ({ database }) => {
  const api = createApi(database.db, {
    baseURL: origin,
    secret: randomBytes(32).toString("base64url"),
  });

  async function register(name = "Ada", email = "ada@example.test") {
    const password = randomBytes(24).toString("base64url");
    const res = await api(
      new Request(origin + "/api/auth/sign-up/email", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ name, email, password }),
      }),
    );
    assert.equal(res.status, 200);
    return { name, email, password, cookie: sessionCookie(res) };
  }

  function client(cookie = ""): JsonifiedClient<ApiClient> {
    return createORPCClient(
      new OpenAPILink(contract, {
        origin,
        url: "/api/v1",
        headers: { origin, ...(cookie ? { cookie } : {}) },
        fetch: async (url, init) => await api(new Request(url, init)),
      }),
    );
  }

  return { api, register, client };
});

test("OpenAPI 3.1 spec publishes all contract routes, schemas, and custom error statuses", async ({
  rest: { api },
}) => {
  const res = await api(new Request(origin + "/api/openapi.json"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const spec = await res.json();
  assert.equal(spec.openapi, "3.1.0");
  assert.equal(spec.info.title, "Kipivo API");
  assert.deepEqual(spec.servers, [{ url: `${origin}/api/v1` }]);
  for (const route of [
    "/auth/capabilities",
    "/capabilities",
    "/credentials",
    "/me",
    "/preferences",
    "/preferences/reset",
    "/sessions",
    "/sessions/{sessionId}",
    "/sessions/revoke-others",
    "/account/password",
    "/account/delete",
    "/relay/tickets",
  ]) {
    assert.ok(spec.paths[route], `missing OpenAPI path ${route}`);
  }
  assert.ok(spec.paths["/preferences"].get);
  assert.ok(spec.paths["/preferences"].patch);
  assert.ok(spec.paths["/sessions/{sessionId}"].delete.responses["503"]);
  assert.ok(spec.paths["/account/delete"].post.responses["403"]);
});

test("OpenAPI REST endpoints work via plain fetch and typed OpenAPILink", async ({
  rest: { api, register, client },
}) => {
  // Public REST route
  const caps = await api(new Request(origin + "/api/v1/auth/capabilities"));
  assert.equal(caps.status, 200);
  assert.deepEqual(await caps.json(), { providers: [], email: false });

  // Anonymous /me returns null
  assert.equal(await client().me(), null);

  const user = await register();
  const authed = client(user.cookie);

  const viewer = await authed.me();
  assert.equal(viewer?.email, user.email);

  const updated = await authed.preferences.update({
    locale: "zh-CN",
    theme: "dark",
    sendKey: "modEnter",
    expandTools: true,
    terminalFontSize: 16,
    customInstructions: "Keep patches minimal.",
  });
  assert.equal(updated.theme, "dark");
  assert.equal(updated.terminalFontSize, 16);

  // Plain REST GET reads the same saved preferences.
  const fetched = await api(
    new Request(origin + "/api/v1/preferences", {
      method: "GET",
      headers: { cookie: user.cookie },
    }),
  );
  assert.equal(fetched.status, 200);
  assert.equal((await fetched.json()).customInstructions, "Keep patches minimal.");

  // Path parameter route DELETE /api/v1/sessions/{sessionId}
  const sessions = await authed.sessions.list();
  assert.equal(sessions.length, 1);
  const notFound = await api(
    new Request(origin + "/api/v1/sessions/nonexistent-id", {
      method: "DELETE",
      headers: { origin, cookie: user.cookie },
    }),
  );
  assert.equal(notFound.status, 404);

  // Reset preferences
  const reset = await authed.preferences.reset();
  assert.equal(reset.theme, "system");
  assert.equal(reset.terminalFontSize, 12);
});

test("OpenAPI mutating routes enforce origin checks and reject desktop origins", async ({
  rest: { api, register },
}) => {
  const { cookie } = await register();

  for (const [method, path, body] of [
    ["PATCH", "/api/v1/preferences", JSON.stringify({ theme: "dark" })],
    ["POST", "/api/v1/preferences/reset", undefined],
    ["DELETE", "/api/v1/sessions/some-id", undefined],
    ["POST", "/api/v1/account/delete", JSON.stringify({ confirmEmail: "ada@example.test" })],
  ] as const) {
    for (const badOrigin of ["", "https://evil.example", "tauri://localhost"]) {
      const headers = new Headers({ cookie });
      if (badOrigin) headers.set("origin", badOrigin);
      if (body) headers.set("content-type", "application/json");
      const res = await api(new Request(origin + path, { method, headers, body }));
      assert.equal(
        res.status,
        403,
        `${method} ${path} with origin "${badOrigin}" must be rejected`,
      );
    }
  }
});
