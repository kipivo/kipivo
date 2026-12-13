import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryNativeAuthCodeStore } from "@kipivo/auth/server";
import { createAuthRoutes } from "./http/auth.js";
import { AuthService } from "./services/auth.service.js";
import { DeviceService } from "./services/device.service.js";
import { InMemoryCloudApiStore } from "./store/index.js";

test("session lookup errors leave cookies untouched and cannot authorize native login", async (t) => {
  const nowMs = Date.now;
  const authService = new AuthService({ authCodes: new InMemoryNativeAuthCodeStore(nowMs), nowMs });
  const routes = createAuthRoutes({
    authService,
    deviceService: new DeviceService({ store: new InMemoryCloudApiStore(), nowMs }),
    cookieSecure: false,
  });
  const { authCookies } = await authService.betterAuth.$context;
  const headers = { cookie: authCookies.sessionToken.name + "=%E0%A4%A" };
  const invalid = await routes.request("/session", { headers });
  assert.equal(invalid.status, 200);
  assert.equal(await invalid.json(), null);
  const mock = t.mock.method(authService.betterAuth.api, "getSession", async () => {
    throw new Error("session store unavailable");
  });
  const session = await routes.request("/session", { headers });
  assert.equal(session.status, 200);
  assert.equal(session.headers.get("cache-control"), "no-store");
  assert.equal(session.headers.has("set-cookie"), false);
  assert.equal(await session.json(), null);
  const issue = await routes.request("/native/issue", { method: "POST", headers });
  assert.equal(issue.status, 401);
  assert.equal(mock.mock.callCount(), 2);
});
