import assert from "node:assert/strict";
import test from "node:test";
import { createAuthClient, startNativeBrowserAuth } from "@kipivo/auth/client";
import { CLOUD_MIGRATIONS_DIR, verification } from "@kipivo/db";
import { createTestPg } from "@voidmix/drizzle/testing/pg";
import { createCloudApiApp } from "./app.js";
import { ResendEmailDelivery } from "./lib/email.js";
import { PgCloudApiStore, PgNativeAuthCodeStore } from "./store/postgres.js";

test("apps/api end-to-end backed by real PostgreSQL (PGlite) + Better Auth + Drizzle ORM: auth, single-use PKCE, pairing claim, push tokens, and revocation", async () => {
  const pg = await createTestPg({ migrationsFolder: CLOUD_MIGRATIONS_DIR });
  try {
    const app = createCloudApiApp({
      db: pg.db,
      store: new PgCloudApiStore(pg.db),
      authCodes: new PgNativeAuthCodeStore(pg.db),
    });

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
      if (setCookie) cookieJar = setCookie.split(";")[0] ?? "";
      const headerToken = res.headers.get("x-kipivo-access-token");
      if (headerToken) bearerToken = headerToken;
      return res;
    };

    const webAuth = createAuthClient({
      apiBaseUrl: "http://cloud.local",
      fetchImpl: appFetch,
      getAccessToken: () => bearerToken,
    });

    // 1. Sign-up + duplicate email 409 check in Better Auth Postgres tables (user/account/session)
    const session = await webAuth.signUpWithEmail({
      email: "pg-owner@kipivo.dev",
      password: "postgres-password-2026",
      name: "PG Owner",
    });
    assert.equal(session.user.email, "pg-owner@kipivo.dev");

    // Native Better Auth endpoint /api/auth/get-session also resolves the exact same session
    const nativeSessionRes = await appFetch("http://cloud.local/api/auth/get-session");
    assert.equal(nativeSessionRes.status, 200);
    const nativeSession = (await nativeSessionRes.json()) as { user: { id: string } } | null;
    assert.equal(nativeSession?.user.id, session.user.id);

    const dupRes = await app.fetch(
      new Request("http://cloud.local/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "pg-owner@kipivo.dev",
          password: "postgres-password-2026",
          name: "Duplicate",
        }),
      }),
    );
    assert.equal(dupRes.status, 409);

    // 2. Single-use PKCE exchange persisted in PostgreSQL native_auth_codes (replay rejected!)
    const pending = await startNativeBrowserAuth({
      webOrigin: "https://kipivo.com",
      surface: "desktop",
    });
    const issueRes = await appFetch("http://cloud.local/api/auth/native/issue", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        surface: "desktop",
        codeChallenge: pending.pkce.codeChallenge,
        redirectUri: pending.redirectUri,
      }),
    });
    assert.equal(issueRes.status, 200);
    const issued = (await issueRes.json()) as { code: string };

    const cb = pending.completeCallback(
      `${pending.redirectUri}?code=${issued.code}&state=${pending.pkce.state}`,
    );
    assert.equal(cb.ok, true);

    const desktopAuth = createAuthClient({
      apiBaseUrl: "http://cloud.local",
      fetchImpl: async (input, init) => app.fetch(new Request(input, init)),
    });
    const exchanged = await desktopAuth.exchangeNativeAuthCode({
      code: cb.code,
      codeVerifier: cb.codeVerifier,
      redirectUri: pending.redirectUri,
      surface: "desktop",
    });
    assert.equal(exchanged.user.id, session.user.id);

    // Replaying the exact same PKCE code MUST fail atomically
    await assert.rejects(() =>
      desktopAuth.exchangeNativeAuthCode({
        code: cb.code,
        codeVerifier: cb.codeVerifier,
        redirectUri: pending.redirectUri,
        surface: "desktop",
      }),
    );

    // 3. Register host device via oRPC -> persist pairing session -> claim single-use pairing code
    const rpcCall = async (path: string, body: unknown) =>
      app.fetch(
        new Request(`http://cloud.local/rpc/${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${exchanged.accessToken}`,
          },
          body: JSON.stringify({ json: body }),
        }),
      );

    const regDeviceRes = await rpcCall("devices/register", {
      label: "Mac Studio",
      surface: "desktop",
      publicKeyFingerprint: "SHA256:0011223344556677",
    });
    assert.equal(regDeviceRes.status, 200);
    const { json: hostDevice } = (await regDeviceRes.json()) as {
      json: { deviceId: string; publicKeyFingerprint: string };
    };

    const pairingCreateRes = await rpcCall("pairing/create", {
      hostDeviceId: hostDevice.deviceId,
      hostPublicKeyFingerprint: hostDevice.publicKeyFingerprint,
      ttlSeconds: 180,
    });
    assert.equal(pairingCreateRes.status, 200);
    const { json: pairing } = (await pairingCreateRes.json()) as {
      json: { pairingCode: string; expiresAt: string };
    };

    const claim1Res = await rpcCall("pairing/claim", { pairingCode: pairing.pairingCode });
    assert.equal(claim1Res.status, 200);
    const { json: claimed } = (await claim1Res.json()) as {
      json: { hostDeviceId: string; claimedAt: string };
    };
    assert.equal(claimed.hostDeviceId, hostDevice.deviceId);

    // Second claim of same pairing code MUST fail 404
    const claim2Res = await rpcCall("pairing/claim", { pairingCode: pairing.pairingCode });
    assert.equal(claim2Res.status, 404);

    // 4. Register, list, and delete content-free push token
    const pushRegRes = await rpcCall("push/register", {
      deviceId: hostDevice.deviceId,
      platform: "ios",
      token: "apns-device-token-1234567890",
    });
    assert.equal(pushRegRes.status, 200);
    const { json: pushRecord } = (await pushRegRes.json()) as { json: { id: string } };

    const pushListRes = await rpcCall("push/list", undefined);
    assert.equal(pushListRes.status, 200);
    const { json: pushList } = (await pushListRes.json()) as { json: Array<{ id: string }> };
    assert.equal(pushList.length, 1);
    assert.equal(pushList[0]?.id, pushRecord.id);

    const pushDelRes = await rpcCall("push/delete", { pushTokenId: pushRecord.id });
    assert.equal(pushDelRes.status, 200);

    // 5. Revoke device persisted in Postgres
    const revokeRes = await rpcCall("devices/revoke", { deviceId: hostDevice.deviceId });
    assert.equal(revokeRes.status, 200);

    const devicesList = await webAuth.listDevices();
    assert.equal(devicesList.length, 1);
    assert.notEqual(devicesList[0]?.revokedAt, null);
  } finally {
    await pg.close();
  }
});

test("apps/api Better Auth + Postgres verifies Resend Magic Link, Password Reset, and OAuth state persistence in verification table", async () => {
  const pg = await createTestPg({ migrationsFolder: CLOUD_MIGRATIONS_DIR });
  try {
    const sentEmails: Array<{ to: string[]; subject: string; text: string }> = [];
    const emailDelivery = new ResendEmailDelivery({
      apiKey: "re_test_12345",
      from: "Kipivo <auth@kipivo.com>",
      async fetchImpl(_input, init) {
        sentEmails.push(
          JSON.parse(String(init?.body ?? "{}")) as {
            to: string[];
            subject: string;
            text: string;
          },
        );
        return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
      },
    });

    const app = createCloudApiApp({
      db: pg.db,
      store: new PgCloudApiStore(pg.db),
      authCodes: new PgNativeAuthCodeStore(pg.db),
      emailDelivery,
      allowDevTokenPreview: true,
      authBaseUrl: "https://api.kipivo.com",
      appWebOrigin: "https://kipivo.com",
      oauthConfigs: {
        github: { clientId: "gh_cid", clientSecret: "gh_csec" },
        google: { clientId: "goog_cid", clientSecret: "goog_csec" },
      },
    });

    // 1. Better Auth Magic Link persists token in Postgres `verification`, sends Resend email, and verifies once
    const magicReq = await app.fetch(
      new Request("https://api.kipivo.com/api/auth/magic-link/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "pg.magic@kipivo.com", name: "PG Magic" }),
      }),
    );
    assert.equal(magicReq.status, 200);
    const { devToken } = (await magicReq.json()) as { devToken: string };
    assert.ok(devToken);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0]?.to[0], "pg.magic@kipivo.com");
    assert.ok(sentEmails[0]?.text.includes("https://kipivo.com/sign-in?magic_token="));

    const magicVerify = await app.fetch(
      new Request("https://api.kipivo.com/api/auth/magic-link/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: devToken }),
      }),
    );
    assert.equal(magicVerify.status, 200);
    const magicSession = (await magicVerify.json()) as {
      user: { email: string; emailVerified: boolean };
    };
    assert.equal(magicSession.user.email, "pg.magic@kipivo.com");
    assert.equal(magicSession.user.emailVerified, true);

    // Replaying same Better Auth magic link token MUST fail
    const magicReplay = await app.fetch(
      new Request("https://api.kipivo.com/api/auth/magic-link/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: devToken }),
      }),
    );
    assert.ok(magicReplay.status >= 400);

    // 2. Better Auth Password Reset updates credential password in Postgres `account` table
    const resetReq = await app.fetch(
      new Request("https://api.kipivo.com/api/auth/password-reset/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "pg.magic@kipivo.com" }),
      }),
    );
    assert.equal(resetReq.status, 200);
    const { devToken: resetToken } = (await resetReq.json()) as { devToken: string };
    assert.ok(resetToken);
    assert.equal(sentEmails.length, 2);

    const resetConfirm = await app.fetch(
      new Request("https://api.kipivo.com/api/auth/password-reset/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: resetToken, newPassword: "postgres-reset-password-999" }),
      }),
    );
    assert.equal(resetConfirm.status, 200);

    const signInRes = await app.fetch(
      new Request("https://api.kipivo.com/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "pg.magic@kipivo.com",
          password: "postgres-reset-password-999",
        }),
      }),
    );
    assert.equal(signInRes.status, 200);

    // 3. Better Auth GitHub & Google OAuth start persist state in Postgres `verification` table
    const ghStart = await app.fetch(
      new Request(
        "https://api.kipivo.com/api/auth/oauth/github/start?format=json&redirect_to=https://kipivo.com/devices",
      ),
    );
    assert.equal(ghStart.status, 200);
    const ghStarted = (await ghStart.json()) as {
      state: string;
      mode: string;
      authorizationUrl: string;
    };
    assert.equal(ghStarted.mode, "provider");
    assert.ok(ghStarted.authorizationUrl.startsWith("https://github.com/login/oauth/authorize?"));
    assert.ok(ghStarted.state.length > 10);

    const gStart = await app.fetch(
      new Request(
        "https://api.kipivo.com/api/auth/oauth/google/start?format=json&redirect_to=https://kipivo.com/devices",
      ),
    );
    assert.equal(gStart.status, 200);
    const gStarted = (await gStart.json()) as {
      state: string;
      mode: string;
      authorizationUrl: string;
    };
    assert.equal(gStarted.mode, "provider");
    assert.ok(
      gStarted.authorizationUrl.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"),
    );

    // Confirm Better Auth persisted both OAuth states in Postgres `verification` table
    const verificationRows = await pg.db.select().from(verification);
    assert.ok(verificationRows.length >= 2);
  } finally {
    await pg.close();
  }
});
