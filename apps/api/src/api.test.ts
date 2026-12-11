import assert from "node:assert/strict";
import test from "node:test";
import { createAuthClient, startNativeBrowserAuth } from "@kipivo/auth/client";
import { createCloudApiApp } from "./app.js";

test("apps/api handles sign-up, sign-in, Desktop PKCE exchange, and lost-device revocation end-to-end", async () => {
  const app = createCloudApiApp();
  let cookieJar = "";
  let bearerToken: string | null = null;

  const appFetch: typeof fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const headers = new Headers(req.headers);
    if (cookieJar) headers.set("cookie", cookieJar);
    const cloned = new Request(req.url, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
    });
    const res = await app.fetch(cloned);
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) {
      cookieJar = setCookie.split(";")[0] ?? "";
    }
    const headerToken = res.headers.get("x-kipivo-access-token");
    if (headerToken) bearerToken = headerToken;
    return res;
  };

  const webAuthClient = createAuthClient({
    apiBaseUrl: "http://cloud.local",
    fetchImpl: appFetch,
    getAccessToken: () => bearerToken,
  });

  // 1. User signs up on Web portal
  const session = await webAuthClient.signUpWithEmail({
    email: "founder@kipivo.dev",
    password: "local-first-password-2026",
    name: "Founder",
  });
  assert.equal(session.user.email, "founder@kipivo.dev");

  const fetchedSession = await webAuthClient.getSession();
  assert.equal(fetchedSession?.user.id, session.user.id);

  // 2. Desktop starts PKCE browser login
  const pendingDesktop = await startNativeBrowserAuth({
    webOrigin: "https://kipivo.dev",
    surface: "desktop",
  });

  // 3. Authenticated Web portal requests single-use code from apps/api
  const issueRes = await appFetch("http://cloud.local/api/auth/native/issue", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      surface: "desktop",
      codeChallenge: pendingDesktop.pkce.codeChallenge,
      redirectUri: pendingDesktop.redirectUri,
    }),
  });
  assert.equal(issueRes.status, 200);
  const issued = (await issueRes.json()) as { code: string };

  // 4. Desktop receives callback URL and exchanges code + PKCE verifier
  const cb = pendingDesktop.completeCallback(
    `${pendingDesktop.redirectUri}?code=${issued.code}&state=${pendingDesktop.pkce.state}`,
  );
  assert.equal(cb.ok, true);

  const desktopAuthClient = createAuthClient({
    apiBaseUrl: "http://cloud.local",
    fetchImpl: async (input, init) => app.fetch(new Request(input, init)),
  });
  const exchanged = await desktopAuthClient.exchangeNativeAuthCode({
    code: cb.code,
    codeVerifier: cb.codeVerifier,
    redirectUri: pendingDesktop.redirectUri,
    surface: "desktop",
  });
  assert.equal(exchanged.user.id, session.user.id);
  assert.ok(exchanged.accessToken.length > 20);

  // 5. Register device and revoke it from Web portal
  const regRes = await appFetch("http://cloud.local/api/auth/devices", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${exchanged.accessToken}`,
    },
    body: JSON.stringify({
      label: "MacBook Pro 16",
      surface: "desktop",
      publicKeyFingerprint: "SHA256:abcdef0123456789abcdef",
    }),
  });
  assert.equal(regRes.status, 200);
  const device = (await regRes.json()) as { deviceId: string };

  const devicesBefore = await webAuthClient.listDevices();
  assert.equal(devicesBefore.length, 1);
  assert.equal(devicesBefore[0]?.revokedAt, null);

  await webAuthClient.revokeDevice(device.deviceId);
  const devicesAfter = await webAuthClient.listDevices();
  assert.notEqual(devicesAfter[0]?.revokedAt, null);
});
