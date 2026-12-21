import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
