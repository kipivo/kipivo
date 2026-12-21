import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createDesktopAuthClient } from "@kipivo/auth/client/desktop";
import { createApi } from "./app.ts";
import { databaseTest } from "./test-support/database.ts";

const origin = "http://127.0.0.1:3100";
const client = { client_id: "kipivo-desktop" };

const test = databaseTest
  .extend("device", ({ database }) => {
    const api = createApi(database.db, { baseURL: origin, secret: randomUUID() });

    function request(path: string, data?: object, headers: Record<string, string> = {}) {
      return api(
        new Request(origin + "/api/auth/" + path, {
          method: data ? "POST" : "GET",
          headers: { origin, "content-type": "application/json", ...headers },
          body: JSON.stringify(data),
        }),
      );
    }

    async function register(name: string) {
      const response = await request("sign-up/email", {
        name,
        email: name + "@example.test",
        password: randomUUID(),
      });
      assert.equal(response.status, 200);
      assert.ok(!response.headers.has("set-auth-token"));
      const cookie = response.headers
        .getSetCookie()
        .find((c) => c.startsWith("kipivo.session_token="));
      assert.ok(cookie);
      return { cookie: cookie.split(";")[0]! };
    }

    async function start() {
      const response = await request("device/code", client);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const { user_code, device_code, verification_uri_complete, interval, expires_in } =
        await response.json();
      assert.match(user_code, /^[A-HJ-NP-Z2-9]{8}$/);
      assert.ok(device_code && device_code !== user_code);
      assert.ok(verification_uri_complete === origin + "/device?user_code=" + user_code);
      assert.equal(interval, 5);
      assert.equal(expires_in, 600);
      return {
        review: "device?user_code=" + user_code,
        decision: { userCode: user_code },
        poll: () =>
          request(
            "device/token",
            {
              ...client,
              device_code,
              grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            },
            { "user-agent": "Kipivo-Desktop/1.0" },
          ),
      };
    }

    return { api, request, register, start };
  })
  .extend("browser", ({ device }) => device.register("ada"));

test("only device and bearer operations accept a cookie-free desktop origin", async ({
  database,
  device: { api, request },
  browser,
}) => {
  const prod = createApi(database.db, {
    baseURL: "https://app.example.test",
    secret: randomUUID(),
  });
  const dev = "http://127.0.0.1:1420";
  const desktop = "tauri://localhost";
  function preflight(from: string, path: string, method = "POST", headers = "content-type") {
    return new Request(origin + "/api/" + path, {
      method: "OPTIONS",
      headers: {
        origin: from,
        "access-control-request-method": method,
        "access-control-request-headers": headers,
      },
    });
  }
  for (const from of [desktop, "http://tauri.localhost", dev]) {
    for (const [path, method] of [
      ["device/code", "POST"],
      ["device/token", "POST"],
      ["sign-out", "POST"],
      ["get-session", "GET"],
    ] as const) {
      const headers = path.startsWith("device/") ? "content-type" : "authorization, content-type";
      const response = await api(preflight(from, "auth/" + path, method, headers));
      assert.equal(response.status, 204);
      assert.equal(response.headers.get("access-control-allow-origin"), from);
      assert.equal(response.headers.get("access-control-allow-methods"), method);
      assert.ok(!response.headers.has("access-control-allow-credentials"));
    }
  }
  assert.equal((await prod(preflight(dev, "auth/device/code"))).status, 403);
  for (const invalid of [
    preflight("null", "auth/device/code"),
    preflight("tauri://localhost.other.test", "auth/device/code"),
    preflight("http://127.0.0.1:1421", "auth/device/code"),
    preflight(desktop, "auth/get-session"),
    preflight(desktop, "auth/device/code", "POST", "x-other"),
    preflight(desktop, "auth/device/approve"),
    preflight(desktop, "auth/device/deny"),
    preflight(desktop, "auth/sign-in/email"),
    preflight(desktop, "rpc/me"),
  ]) {
    const response = await api(invalid);
    assert.equal(response.status, 403);
    assert.ok(!response.headers.has("access-control-allow-origin"));
  }
  for (const path of ["sign-out", "device/approve", "sign-in/email", "device/code"]) {
    assert.equal((await request(path, {}, { ...browser, origin: desktop })).status, 403);
  }
  assert.equal((await request("sign-out", {}, { origin: desktop })).status, 403);
  assert.equal(
    (await request("get-session", undefined, { origin: desktop, ...browser })).status,
    403,
  );
  assert.equal((await request("device/approve", {}, { origin: desktop })).status, 403);
});

test("only the public desktop client can request an unbound code", async ({
  device: { api, request },
}) => {
  for (const input of [
    { client_id: "other" },
    { ...client, user_id: "fake" },
    { ...client, user_id: "" },
    { ...client, scope: "all" },
    { ...client, scope: "" },
  ]) {
    assert.equal((await request("device/code", input)).status, 400);
  }
  for (const extra of ["", "&user_id=fake&user_id=", "&scope=all&scope="]) {
    const response = await api(
      new Request(origin + "/api/auth/device/code", {
        method: "POST",
        headers: { origin, "content-type": "application/x-www-form-urlencoded" },
        body: "client_id=kipivo-desktop" + extra,
      }),
    );
    assert.equal(response.status, 400);
  }
  assert.equal(
    (await request("device/code", client, { "content-type": "application/json; charset=UTF-8" }))
      .status,
    200,
  );
  assert.equal(
    (await request("device/code", client, { origin: "https://other.test" })).status,
    403,
  );
});

test("pending, slowdown, expiration and denial never issue a session", async ({
  database,
  device: { start, request },
  browser,
}) => {
  const pending = await start();
  assert.equal((await (await pending.poll()).json()).error, "authorization_pending");
  assert.equal((await (await pending.poll()).json()).error, "slow_down");
  await database.exec(
    `UPDATE "device_code" SET expires_at = NOW() - INTERVAL '1 minute', last_polled_at = NULL`,
  );
  assert.equal((await (await pending.poll()).json()).error, "expired_token");

  const denied = await start();
  assert.equal((await request(denied.review, undefined, browser)).status, 200);
  assert.equal((await request("device/deny", denied.decision, browser)).status, 200);
  assert.equal((await (await denied.poll()).json()).error, "access_denied");
});

test("desktop authorization uses an independent, revocable Better Auth session", async ({
  device: { start, request, register },
  browser,
}) => {
  const other = await register("grace");
  const flow = await start();
  assert.equal((await request("device/approve", flow.decision)).status, 401);
  assert.equal((await request("device/approve", flow.decision, browser)).status, 400);
  const review = await request(flow.review, undefined, browser);
  assert.equal((await review.json()).client_id, client.client_id);
  for (const action of ["approve", "deny"]) {
    assert.equal((await request("device/" + action, flow.decision, other)).status, 403);
  }
  assert.equal(
    (await request("device/approve", flow.decision, { ...browser, origin: "" })).status,
    403,
  );
  assert.equal((await request("device/approve", flow.decision, browser)).status, 200);
  assert.equal((await request("device/deny", flow.decision, browser)).status, 400);

  const exchange = await flow.poll();
  assert.equal(exchange.status, 200);
  assert.equal(exchange.headers.get("cache-control"), "no-store");
  const { access_token } = await exchange.json();
  assert.ok(access_token);
  assert.equal((await (await flow.poll()).json()).error, "invalid_grant");
  const desktop = { authorization: "Bearer " + access_token };
  const session = async () => (await request("get-session", undefined, desktop)).json();
  const current = await session();
  assert.equal(current?.user.name, "ada");
  assert.equal(current?.session.userAgent, "Kipivo-Desktop/1.0");
  assert.equal((await request("sign-out", {}, desktop)).status, 200);
  assert.ok((await session()) === null);
  assert.equal((await (await request("get-session", undefined, browser)).json()).user.name, "ada");
});

test("the shipped desktop client can restore and revoke its own bearer session", async ({
  device: { api, request },
  browser,
}) => {
  const from = "tauri://localhost";
  const webview: typeof fetch = async (url, init) => {
    const req = new Request(url, init);
    assert.equal(req.credentials, "omit");
    assert.equal(req.redirect, "error");
    assert.equal(req.cache, "no-store");
    req.headers.set("origin", from);
    req.headers.set("user-agent", "Kipivo-Desktop/0.1.0");
    const response = await api(req);
    assert.equal(response.headers.get("access-control-allow-origin"), from);
    assert.ok(!response.headers.has("set-cookie"));
    assert.ok(!response.headers.has("set-auth-token"));
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response;
  };
  const auth = createDesktopAuthClient(origin, webview);
  const { data: codes } = await auth.device.code(client);
  assert.ok(codes);
  assert.equal(
    (await request("device?user_code=" + codes.user_code, undefined, browser)).status,
    200,
  );
  assert.equal(
    (await request("device/approve", { userCode: codes.user_code }, browser)).status,
    200,
  );
  const { data } = await auth.device.token({
    ...client,
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: codes.device_code,
  });
  assert.ok(data?.access_token);
  const fetchOptions = { auth: { type: "Bearer", token: data.access_token } } as const;
  const restored = createDesktopAuthClient(origin, webview);
  const { data: viewer } = await restored.getSession({ fetchOptions });
  assert.equal(viewer?.user.name, "ada");
  assert.equal(viewer?.session.userAgent, "Kipivo-Desktop/0.1.0");
  assert.ok((await restored.signOut({ fetchOptions })).data?.success);
  const after = await auth.getSession({ fetchOptions });
  assert.ok(!after.error && after.data === null);
  assert.equal((await (await request("get-session", undefined, browser)).json()).user.name, "ada");
});
