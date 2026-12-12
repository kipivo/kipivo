import assert from "node:assert/strict";
import test from "node:test";
import { createAuthClient, startNativeBrowserAuth } from "@kipivo/auth/client";
import { CLOUD_MIGRATIONS_DIR } from "@kipivo/db";
import { createTestPg } from "@voidmix/drizzle/testing/pg";
import { createCloudApiApp } from "./app.js";
import { ResendEmailDelivery } from "./lib/email.js";
import { PgCloudApiStore, PgNativeAuthCodeStore } from "./store/postgres.js";

test("apps/api end-to-end backed by real PostgreSQL (PGlite) + Drizzle ORM: auth, single-use PKCE, pairing claim, push tokens, and revocation", async () => {
  const pg = await createTestPg({ migrationsFolder: CLOUD_MIGRATIONS_DIR });
  try {
    const app = createCloudApiApp({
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

    // 1. Sign-up + duplicate email 409 check in Postgres
    const session = await webAuth.signUpWithEmail({
      email: "pg-owner@kipivo.dev",
      password: "postgres-password-2026",
      name: "PG Owner",
    });
    assert.equal(session.user.email, "pg-owner@kipivo.dev");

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
      webOrigin: "https://kipivo.dev",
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

test("apps/api Postgres store verifies Resend email delivery, Magic Link, Password Reset, and real GitHub/Google OAuth code exchange", async () => {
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
      store: new PgCloudApiStore(pg.db),
      authCodes: new PgNativeAuthCodeStore(pg.db),
      emailDelivery,
      allowDevTokenPreview: true,
      appWebOrigin: "https://next.kipivo.com",
      oauthConfigs: {
        github: { clientId: "gh_cid", clientSecret: "gh_csec" },
        google: { clientId: "goog_cid", clientSecret: "goog_csec" },
      },
      async authFetchImpl(input) {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "https://github.com/login/oauth/access_token") {
          return new Response(JSON.stringify({ access_token: "gh_tok_1" }), { status: 200 });
        }
        if (url === "https://api.github.com/user") {
          return new Response(
            JSON.stringify({ id: 4242, login: "zack", name: "Zack", email: null }),
            { status: 200 },
          );
        }
        if (url === "https://api.github.com/user/emails") {
          return new Response(
            JSON.stringify([{ email: "zack@kipivo.com", primary: true, verified: true }]),
            { status: 200 },
          );
        }
        if (url === "https://oauth2.googleapis.com/token") {
          return new Response(JSON.stringify({ access_token: "goog_tok_1" }), { status: 200 });
        }
        if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
          return new Response(
            JSON.stringify({
              sub: "google-sub-99",
              email: "zack.g@kipivo.com",
              email_verified: true,
              name: "Zack G",
            }),
            { status: 200 },
          );
        }
        return new Response("not found", { status: 404 });
      },
    });

    // 1. Magic link triggers Resend email + creates verified Postgres user
    const magicReq = await app.fetch(
      new Request("https://api.next.kipivo.com/api/auth/magic-link/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "pg.magic@kipivo.com", name: "PG Magic" }),
      }),
    );
    assert.equal(magicReq.status, 200);
    const { devToken } = (await magicReq.json()) as { devToken: string };
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0]?.to[0], "pg.magic@kipivo.com");
    assert.ok(sentEmails[0]?.text.includes("https://next.kipivo.com/sign-in?magic_token="));

    const magicVerify = await app.fetch(
      new Request("https://api.next.kipivo.com/api/auth/magic-link/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: devToken }),
      }),
    );
    assert.equal(magicVerify.status, 200);

    // 2. Password reset updates Postgres user password_hash
    const resetReq = await app.fetch(
      new Request("https://api.next.kipivo.com/api/auth/password-reset/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "pg.magic@kipivo.com" }),
      }),
    );
    const { devToken: resetToken } = (await resetReq.json()) as { devToken: string };
    assert.equal(sentEmails.length, 2);

    const resetConfirm = await app.fetch(
      new Request("https://api.next.kipivo.com/api/auth/password-reset/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: resetToken, newPassword: "postgres-reset-password-999" }),
      }),
    );
    assert.equal(resetConfirm.status, 200);

    const signInRes = await app.fetch(
      new Request("https://api.next.kipivo.com/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "pg.magic@kipivo.com",
          password: "postgres-reset-password-999",
        }),
      }),
    );
    assert.equal(signInRes.status, 200);

    // 3. Real GitHub OAuth code -> token -> /user + /user/emails exchange persisted in Postgres
    const ghStart = await app.fetch(
      new Request(
        "https://api.next.kipivo.com/api/auth/oauth/github/start?format=json&redirect_to=https://next.kipivo.com/devices",
      ),
    );
    const ghStarted = (await ghStart.json()) as {
      state: string;
      mode: string;
      authorizationUrl: string;
    };
    assert.equal(ghStarted.mode, "provider");
    assert.ok(ghStarted.authorizationUrl.startsWith("https://github.com/login/oauth/authorize?"));

    const ghCb = await app.fetch(
      new Request(
        `https://api.next.kipivo.com/api/auth/oauth/github/callback?format=json&state=${encodeURIComponent(ghStarted.state)}&code=gh_auth_code_1`,
      ),
    );
    assert.equal(ghCb.status, 200);
    const ghSession = (await ghCb.json()) as { user: { email: string; name: string } };
    assert.equal(ghSession.user.email, "zack@kipivo.com");
    assert.equal(ghSession.user.name, "Zack");

    // 4. Real Google OAuth code -> token -> userinfo exchange persisted in Postgres
    const gStart = await app.fetch(
      new Request(
        "https://api.next.kipivo.com/api/auth/oauth/google/start?format=json&redirect_to=https://next.kipivo.com/devices",
      ),
    );
    const gStarted = (await gStart.json()) as { state: string; mode: string };
    assert.equal(gStarted.mode, "provider");

    const gCb = await app.fetch(
      new Request(
        `https://api.next.kipivo.com/api/auth/oauth/google/callback?format=json&state=${encodeURIComponent(gStarted.state)}&code=goog_auth_code_1`,
      ),
    );
    assert.equal(gCb.status, 200);
    const gSession = (await gCb.json()) as { user: { id: string; email: string } };
    assert.equal(gSession.user.email, "zack.g@kipivo.com");

    // 5. Replaying the exact same persisted Postgres OAuth state MUST fail 401
    const gReplay = await app.fetch(
      new Request(
        `https://api.next.kipivo.com/api/auth/oauth/google/callback?format=json&state=${encodeURIComponent(gStarted.state)}&code=goog_auth_code_1`,
      ),
    );
    assert.equal(gReplay.status, 401);
  } finally {
    await pg.close();
  }
});

test("apps/api OAuth strictly rejects unverified GitHub/Google emails and links returning users by stable providerAccountId", async () => {
  const pg = await createTestPg({ migrationsFolder: CLOUD_MIGRATIONS_DIR });
  try {
    let ghEmailsPayload: Array<{ email: string; primary: boolean; verified: boolean }> = [
      { email: "unverified@example.com", primary: true, verified: false },
    ];
    let googleVerified = false;
    let googleEmail = "unverified.g@example.com";

    const app = createCloudApiApp({
      store: new PgCloudApiStore(pg.db),
      authCodes: new PgNativeAuthCodeStore(pg.db),
      oauthConfigs: {
        github: { clientId: "gh_cid", clientSecret: "gh_csec" },
        google: { clientId: "goog_cid", clientSecret: "goog_csec" },
      },
      async authFetchImpl(input) {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "https://github.com/login/oauth/access_token") {
          return new Response(JSON.stringify({ access_token: "gh_tok_2" }), { status: 200 });
        }
        if (url === "https://api.github.com/user") {
          return new Response(
            JSON.stringify({ id: 777, login: "octo", name: "Octo", email: "spoof@example.com" }),
            { status: 200 },
          );
        }
        if (url === "https://api.github.com/user/emails") {
          return new Response(JSON.stringify(ghEmailsPayload), { status: 200 });
        }
        if (url === "https://oauth2.googleapis.com/token") {
          return new Response(JSON.stringify({ access_token: "goog_tok_2" }), { status: 200 });
        }
        if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
          return new Response(
            JSON.stringify({
              sub: "google-sub-777",
              email: googleEmail,
              email_verified: googleVerified,
              name: "Google Octo",
            }),
            { status: 200 },
          );
        }
        return new Response("not found", { status: 404 });
      },
    });

    // GitHub with only unverified email must be rejected 403 (even if /user.email is populated)
    const ghStart1 = (await (
      await app.fetch(new Request("https://api.kipivo.com/api/auth/oauth/github/start?format=json"))
    ).json()) as { state: string };
    const ghUnverified = await app.fetch(
      new Request(
        `https://api.kipivo.com/api/auth/oauth/github/callback?format=json&state=${encodeURIComponent(ghStart1.state)}&code=c1`,
      ),
    );
    assert.equal(ghUnverified.status, 403);
    assert.equal(((await ghUnverified.json()) as { code: string }).code, "OAUTH_EMAIL_UNVERIFIED");

    // Google with email_verified: false must be rejected 403
    const gStart1 = (await (
      await app.fetch(new Request("https://api.kipivo.com/api/auth/oauth/google/start?format=json"))
    ).json()) as { state: string };
    const gUnverified = await app.fetch(
      new Request(
        `https://api.kipivo.com/api/auth/oauth/google/callback?format=json&state=${encodeURIComponent(gStart1.state)}&code=c2`,
      ),
    );
    assert.equal(gUnverified.status, 403);
    assert.equal(((await gUnverified.json()) as { code: string }).code, "OAUTH_EMAIL_UNVERIFIED");

    // Once verified, GitHub creates account linked to providerAccountId=777;
    // subsequent login with a changed verified email still resolves the SAME userId!
    ghEmailsPayload = [{ email: "octo-v1@kipivo.com", primary: true, verified: true }];
    const ghStart2 = (await (
      await app.fetch(new Request("https://api.kipivo.com/api/auth/oauth/github/start?format=json"))
    ).json()) as { state: string };
    const ghFirst = (await (
      await app.fetch(
        new Request(
          `https://api.kipivo.com/api/auth/oauth/github/callback?format=json&state=${encodeURIComponent(ghStart2.state)}&code=c3`,
        ),
      )
    ).json()) as { user: { id: string; email: string } };

    ghEmailsPayload = [{ email: "octo-v2@kipivo.com", primary: true, verified: true }];
    const ghStart3 = (await (
      await app.fetch(new Request("https://api.kipivo.com/api/auth/oauth/github/start?format=json"))
    ).json()) as { state: string };
    const ghSecond = (await (
      await app.fetch(
        new Request(
          `https://api.kipivo.com/api/auth/oauth/github/callback?format=json&state=${encodeURIComponent(ghStart3.state)}&code=c4`,
        ),
      )
    ).json()) as { user: { id: string; email: string } };
    assert.equal(ghSecond.user.id, ghFirst.user.id);

    // Same for Google once email_verified is true
    googleVerified = true;
    googleEmail = "octo-google@kipivo.com";
    const gStart2 = (await (
      await app.fetch(new Request("https://api.kipivo.com/api/auth/oauth/google/start?format=json"))
    ).json()) as { state: string };
    const gOk = await app.fetch(
      new Request(
        `https://api.kipivo.com/api/auth/oauth/google/callback?format=json&state=${encodeURIComponent(gStart2.state)}&code=c5`,
      ),
    );
    assert.equal(gOk.status, 200);
  } finally {
    await pg.close();
  }
});
