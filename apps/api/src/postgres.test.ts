import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createAuthClient, startNativeBrowserAuth } from "@kipivo/auth/client";
import { CLOUD_BASELINE_DDL, type CloudDatabase } from "@kipivo/db";
import { drizzle } from "drizzle-orm/pglite";
import { createCloudApiApp } from "./app.js";
import { PgCloudApiStore, PgNativeAuthCodeStore } from "./store/postgres.js";

test("apps/api end-to-end backed by real PostgreSQL (PGlite) + Drizzle ORM: auth, single-use PKCE, pairing claim, push tokens, and revocation", async () => {
  const pglite = new PGlite();
  try {
    await pglite.exec(CLOUD_BASELINE_DDL);
    const db = drizzle({ client: pglite }) as unknown as CloudDatabase;

    const app = createCloudApiApp({
      store: new PgCloudApiStore(db),
      authCodes: new PgNativeAuthCodeStore(db),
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
    await pglite.close();
  }
});
