import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { trustedProxyIps } from "@kipivo/auth/proxy";
import { vi } from "vitest";
import { databaseTest as test } from "./test-support/database.js";

test("production auth limits are per client and ignore untrusted forwarding headers", async ({
  database,
}) => {
  // Better Auth reads the environment when the module is first loaded in this worker.
  vi.stubEnv("NODE_ENV", "production");
  const { createApi } = await import("./app.js");
  const origin = "https://app.example.test";
  const api = createApi(database.db, {
    baseURL: origin,
    secret: randomBytes(32).toString("base64url"),
    trustedPeers: trustedProxyIps.parse("192.0.2.1"),
    sendEmail: async () => {},
  });

  async function register(ip: string, forwarded: string) {
    const request = new Request(origin + "/api/auth/sign-up/email", {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-real-ip": forwarded },
      body: JSON.stringify({
        name: "Example",
        email: randomUUID() + "@example.test",
        password: randomUUID(),
      }),
    });
    const response = await api(Object.assign(request, { ip }));
    return response.status;
  }

  for (let n = 1; n <= 4; n++) {
    assert.equal(await register("192.0.2.1", "198.51.100." + n), 200);
  }
  for (let n = 1; n <= 4; n++) {
    assert.equal(await register("192.0.2.2", "198.51.100." + n), n === 4 ? 429 : 200);
  }

  async function issueCode(ip: string) {
    const request = new Request(origin + "/api/auth/device/code", {
      method: "POST",
      headers: { origin: "tauri://localhost", "content-type": "application/json" },
      body: JSON.stringify({ client_id: "kipivo-desktop" }),
    });
    return api(Object.assign(request, { ip }));
  }
  for (let n = 1; n <= 6; n++) {
    assert.equal((await issueCode("192.0.2.2")).status, n === 6 ? 429 : 200);
  }
  const issued = await issueCode("192.0.2.3");
  assert.equal(issued.status, 200);
  const { user_code } = await issued.json();

  // Verifying a code has a separate budget from issuing it, even on a shared IP.
  for (let n = 1; n <= 11; n++) {
    const request = new Request(origin + "/api/auth/device?user_code=" + user_code);
    const response = await api(Object.assign(request, { ip: "192.0.2.2" }));
    assert.equal(response.status, n === 11 ? 429 : 200);
  }

  // Magic-link email requests enforce their own 5-per-minute budget.
  for (let n = 1; n <= 6; n++) {
    const request = new Request(origin + "/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ email: "magic@example.test", callbackURL: "/" }),
    });
    const response = await api(Object.assign(request, { ip: "192.0.2.9" }));
    assert.equal(response.status, n === 6 ? 429 : 200);
  }
});
