import assert from "node:assert/strict";
import test from "node:test";
import { createAuthClient, startNativeBrowserAuth } from "@kipivo/auth/client";
import { createCloudApiApp } from "./app.js";
import { loadApiEnv } from "./env.js";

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
  for (const redirectUri of [
    "https://untrusted.invalid/callback",
    "http://127.0.0.1:49201/other",
  ]) {
    const rejected = await appFetch("http://cloud.local/api/auth/native/issue", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        surface: "desktop",
        codeChallenge: pendingDesktop.pkce.codeChallenge,
        redirectUri,
      }),
    });
    assert.equal(rejected.status, 400);
  }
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

test("apps/api oRPC enforces authed middleware and CORS rejects unlisted origins", async () => {
  const app = createCloudApiApp({ allowedOrigins: ["http://localhost:3000"] });

  // Unlisted CORS origin must not receive a whitelisted Access-Control-Allow-Origin
  const evilCorsRes = await app.fetch(
    new Request("http://cloud.local/health", {
      headers: { origin: "https://evil.example" },
    }),
  );
  assert.equal(evilCorsRes.status, 200);
  assert.equal(evilCorsRes.headers.get("access-control-allow-origin"), null);

  // Unauthenticated oRPC mutation returns 401 UNAUTHORIZED
  const unauthRpcRes = await app.fetch(
    new Request("http://cloud.local/rpc/devices/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        json: {
          label: "Unauthorized Device",
          surface: "desktop",
          publicKeyFingerprint: "SHA256:1234567890abcdef",
        },
      }),
    }),
  );
  assert.equal(unauthRpcRes.status, 401);

  // Authenticated oRPC device registration & pairing share DeviceService with REST
  const signUpRes = await app.fetch(
    new Request("http://cloud.local/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "rpc-user@kipivo.dev",
        password: "local-first-password-2026",
        name: "RPC User",
      }),
    }),
  );
  assert.equal(signUpRes.status, 200);
  const token = signUpRes.headers.get("x-kipivo-access-token");
  assert.ok(token);

  const registerRpcRes = await app.fetch(
    new Request("http://cloud.local/rpc/devices/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        json: {
          label: "Studio Display Mac",
          surface: "desktop",
          publicKeyFingerprint: "SHA256:fedcba9876543210",
        },
      }),
    }),
  );
  assert.equal(registerRpcRes.status, 200);
  const registeredPayload = (await registerRpcRes.json()) as {
    json: { deviceId: string; label: string };
  };
  assert.equal(registeredPayload.json.label, "Studio Display Mac");

  // Device registered over oRPC is visible over REST
  const restDevicesRes = await app.fetch(
    new Request("http://cloud.local/api/auth/devices", {
      headers: { authorization: `Bearer ${token}` },
    }),
  );
  assert.equal(restDevicesRes.status, 200);
  const restDevices = (await restDevicesRes.json()) as Array<{ deviceId: string }>;
  assert.equal(restDevices.length, 1);
  assert.equal(restDevices[0]?.deviceId, registeredPayload.json.deviceId);
});

test("Magic Link, Password Reset, OAuth dev preview, and CLI PKCE flow work end to end", async () => {
  const app = createCloudApiApp({ allowDevTokenPreview: true });

  // 1. Magic Link sign-in creates verified account and single-use token
  const magicReq = await app.fetch(
    new Request("http://cloud.local/api/auth/magic-link/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "magic@kipivo.dev", name: "Magic User" }),
    }),
  );
  assert.equal(magicReq.status, 200);
  const magicPayload = (await magicReq.json()) as { ok: true; devToken?: string };
  assert.ok(magicPayload.devToken);

  const magicVerify = await app.fetch(
    new Request("http://cloud.local/api/auth/magic-link/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: magicPayload.devToken }),
    }),
  );
  assert.equal(magicVerify.status, 200);
  const magicSession = (await magicVerify.json()) as {
    user: { email: string; emailVerified: boolean };
  };
  assert.equal(magicSession.user.email, "magic@kipivo.dev");
  assert.equal(magicSession.user.emailVerified, true);

  // Reusing same magic link fails
  const magicReplay = await app.fetch(
    new Request("http://cloud.local/api/auth/magic-link/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: magicPayload.devToken }),
    }),
  );
  assert.equal(magicReplay.status, 401);

  // 2. Password Reset flow updates password and allows email sign-in
  const resetReq = await app.fetch(
    new Request("http://cloud.local/api/auth/password-reset/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "magic@kipivo.dev" }),
    }),
  );
  assert.equal(resetReq.status, 200);
  const resetPayload = (await resetReq.json()) as { ok: true; devToken?: string };
  assert.ok(resetPayload.devToken);

  const resetConfirm = await app.fetch(
    new Request("http://cloud.local/api/auth/password-reset/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: resetPayload.devToken,
        newPassword: "new-strong-password-456",
      }),
    }),
  );
  assert.equal(resetConfirm.status, 200);

  const signInAfterReset = await app.fetch(
    new Request("http://cloud.local/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "magic@kipivo.dev",
        password: "new-strong-password-456",
      }),
    }),
  );
  assert.equal(signInAfterReset.status, 200);
  const cliToken = signInAfterReset.headers.get("x-kipivo-access-token");
  assert.ok(cliToken);

  // 3. OAuth Dev Preview start -> callback
  const startUrl = "http://cloud.local/api/auth/oauth/github/start?format=json";
  assert.equal(
    (await app.request(startUrl + "&redirect_to=https://untrusted.invalid/devices")).status,
    400,
  );
  assert.equal(
    (
      await app.request(startUrl + "&redirect_to=https://kipivo.com/devices", {
        headers: { "x-forwarded-proto": "https", "x-forwarded-host": "untrusted.invalid" },
      })
    ).status,
    400,
  );
  const oauthStart = await app.fetch(
    new Request(
      "http://cloud.local/api/auth/oauth/github/start?format=json&redirect_to=http://localhost:3000/account/devices",
    ),
  );
  assert.equal(oauthStart.status, 200);
  const oauthStarted = (await oauthStart.json()) as { authorizationUrl: string; mode: string };
  assert.equal(oauthStarted.mode, "dev_preview");

  const oauthCallback = await app.fetch(
    new Request(`${oauthStarted.authorizationUrl}&format=json`),
  );
  assert.equal(oauthCallback.status, 200);
  const oauthSession = (await oauthCallback.json()) as { user: { email: string } };
  assert.equal(oauthSession.user.email, "github.dev@kipivo.dev");

  const previewCookies = oauthCallback.headers.getSetCookie();
  assert.ok(previewCookies.some((cookie) => /; HttpOnly/i.test(cookie)));
  const browserSession = await app.request("http://cloud.local/api/auth/session", {
    headers: { cookie: previewCookies.map((cookie) => cookie.split(";")[0]).join("; ") },
  });
  assert.deepEqual(await browserSession.json(), oauthSession);
  assert.equal((await app.request(oauthStarted.authorizationUrl)).status, 401);

  // 4. CLI PKCE native code issue & exchange
  const cliPending = await startNativeBrowserAuth({
    webOrigin: "http://localhost:3000",
    surface: "cli",
    redirectUri: "http://127.0.0.1:49201/callback",
  });
  assert.ok(cliPending.authorizeUrl.startsWith("http://localhost:3000/cli-sign-in?"));
  const issueRes = await app.fetch(
    new Request("http://cloud.local/api/auth/native/issue", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${cliToken}`,
      },
      body: JSON.stringify({
        surface: "cli",
        codeChallenge: cliPending.pkce.codeChallenge,
        redirectUri: cliPending.redirectUri,
      }),
    }),
  );
  assert.equal(issueRes.status, 200);
  const issued = (await issueRes.json()) as { code: string };

  const exchangeRes = await app.fetch(
    new Request("http://cloud.local/api/auth/native/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: issued.code,
        codeVerifier: cliPending.pkce.codeVerifier,
        redirectUri: cliPending.redirectUri,
        surface: "cli",
      }),
    }),
  );
  assert.equal(exchangeRes.status, 200);
  const exchanged = (await exchangeRes.json()) as { accessToken: string; user: { email: string } };
  assert.ok(exchanged.accessToken);
  assert.equal(exchanged.user.email, "magic@kipivo.dev");
});

test("loadApiEnv production matrix forbids dev token preview and default app fails closed when email/OAuth are unconfigured", async () => {
  // 1. NODE_ENV=production without RESEND_API_KEY must NEVER enable dev preview
  for (const config of [{}, { AUTH_SECRET: "short" }, { BETTER_AUTH_SECRET: "short" }]) {
    assert.throws(() => loadApiEnv({ NODE_ENV: "production", ...config }), /AUTH_SECRET/);
  }
  const secret = "x".repeat(32);
  assert.equal(
    loadApiEnv({ NODE_ENV: "production", BETTER_AUTH_SECRET: secret }).authSecret,
    secret,
  );
  assert.ok(loadApiEnv({ NODE_ENV: "development" }).authSecret);
  const prodEnv = loadApiEnv({ NODE_ENV: "production", AUTH_SECRET: secret });
  assert.equal(prodEnv.isProduction, true);
  assert.equal(prodEnv.allowDevTokenPreview, false);
  assert.equal(prodEnv.cookieSecure, true);
  assert.equal(prodEnv.emailConfigured, false);
  assert.equal(prodEnv.appWebOrigin, "https://kipivo.com");
  assert.ok(prodEnv.startupWarnings.some((w) => w.includes("RESEND_API_KEY")));

  // 2. Explicitly enabling ALLOW_DEV_TOKEN_PREVIEW=true in production throws at startup
  assert.throws(
    () => loadApiEnv({ NODE_ENV: "production", ALLOW_DEV_TOKEN_PREVIEW: "true" }),
    /forbidden when NODE_ENV=production/,
  );

  // 3. Development also requires explicit opt-in
  const devDefault = loadApiEnv({ NODE_ENV: "development" });
  assert.equal(devDefault.allowDevTokenPreview, false);
  const devOptIn = loadApiEnv({ NODE_ENV: "development", ALLOW_DEV_TOKEN_PREVIEW: "true" });
  assert.equal(devOptIn.allowDevTokenPreview, true);

  // 4. Default createCloudApiApp fails closed (503) when email & OAuth providers are missing
  const app = createCloudApiApp();
  const magicRes = await app.fetch(
    new Request("http://cloud.local/api/auth/magic-link/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "prod-check@kipivo.com" }),
    }),
  );
  assert.equal(magicRes.status, 503);
  assert.equal(((await magicRes.json()) as { code: string }).code, "EMAIL_DELIVERY_UNAVAILABLE");

  const resetRes = await app.fetch(
    new Request("http://cloud.local/api/auth/password-reset/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "prod-check@kipivo.com" }),
    }),
  );
  assert.equal(resetRes.status, 503);
  assert.equal(((await resetRes.json()) as { code: string }).code, "EMAIL_DELIVERY_UNAVAILABLE");

  const oauthRes = await app.fetch(
    new Request("http://cloud.local/api/auth/oauth/github/start?format=json"),
  );
  assert.equal(oauthRes.status, 503);
  assert.equal(((await oauthRes.json()) as { code: string }).code, "OAUTH_NOT_CONFIGURED");
});
