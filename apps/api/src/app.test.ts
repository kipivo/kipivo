import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { AuthEmailMessage } from "@kipivo/auth/server";
import { verifyRelayTicket } from "@kipivo/protocol/relay";
import { createRpcClient, isSessionRevocationError } from "@kipivo/rpc/client";
import { createApi } from "./app.js";
import { blockSessionDeletion, databaseTest } from "./test-support/database.js";

const origin = "http://127.0.0.1:3100";

function rpcFor(api: ReturnType<typeof createApi>) {
  return (cookie = "", onResponse?: (response: Response) => void) =>
    createRpcClient({
      origin,
      headers: { origin, ...(cookie ? { cookie } : {}) },
      fetch: async (url, init) => {
        const response = await api(new Request(url, init));
        onResponse?.(response);
        return response;
      },
    });
}

function sessionCookie(response: Response) {
  const header = response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("kipivo.session_token="));
  assert.ok(header && header.toLowerCase().includes("httponly"));
  return header.slice(0, header.indexOf(";"));
}

const test = databaseTest
  .extend("client", ({ database }) => {
    const api = createApi(database.db, {
      baseURL: origin,
      secret: randomBytes(32).toString("base64url"),
    });

    function post(path: string, data: object, cookie = "") {
      return api(
        new Request(origin + "/api/auth/" + path, {
          method: "POST",
          headers: { origin, "content-type": "application/json", cookie },
          body: JSON.stringify(data),
        }),
      );
    }

    return { api, post, rpc: rpcFor(api) };
  })
  .extend("registered", async ({ client }) => {
    const { post } = client;
    const name = "Ada";
    const email = "ada@example.com";
    const password = randomBytes(24).toString("base64url");
    const signUp = await post("sign-up/email", { name, email, password });
    assert.equal(signUp.status, 200);
    assert.equal(signUp.headers.get("cache-control"), "no-store");
    assert.ok(!("token" in (await signUp.json())));
    const cookie = sessionCookie(signUp);
    return { name, email, password, cookie };
  });

test("the health check and anonymous session work without credentials", async ({
  client: { api, rpc },
}) => {
  const health = await api(new Request(origin + "/api/health"));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  const capabilities = { providers: [], email: false, relay: false, webSearch: false };
  for (const path of ["/api/capabilities", "/api/v1/capabilities"]) {
    const response = await api(new Request(origin + path));
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), capabilities);
  }
  assert.deepEqual(await rpc().capabilities(), capabilities);
  assert.equal(await rpc().me(), null);
  assert.deepEqual(await rpc().authCapabilities(), { providers: [], email: false });
});

test("auth and RPC reject missing or unrelated origins", async ({ client: { api } }) => {
  for (const path of ["/api/auth/sign-up/email", "/api/rpc/me"]) {
    for (const badOrigin of ["", "https://unrelated.example"]) {
      const headers = new Headers();
      if (badOrigin) headers.set("origin", badOrigin);
      const response = await api(new Request(origin + path, { method: "POST", headers }));
      assert.equal(response.status, 403);
    }
  }
});

test("RPC forwards renewed cookies only to the requesting session", async ({
  database,
  client: { api, post, rpc },
  registered: { cookie, email },
}) => {
  await database.exec(`UPDATE "session" SET expires_at = NOW() + INTERVAL '1 day'`);
  const [refresh, guest] = await Promise.all([
    api(new Request(origin + "/api/rpc/me", { method: "POST", headers: { origin, cookie } })),
    api(new Request(origin + "/api/rpc/me", { method: "POST", headers: { origin } })),
  ]);
  assert.equal(guest.status, 200);
  assert.equal(guest.headers.has("set-cookie"), false);
  assert.equal(refresh.status, 200);
  assert.equal(refresh.headers.get("cache-control"), "no-store");
  const renewed = sessionCookie(refresh);
  assert.equal(await rpc().me(), null);
  const session = rpc(renewed);
  assert.equal((await session.me())?.email, email);
  assert.equal((await post("sign-out", {}, renewed)).status, 200);
  assert.equal(await session.me(), null, "signing out must revoke the renewed session");
});

test("Better Auth and the oRPC client share a database-backed session", async ({
  client: { post, rpc },
  registered,
}) => {
  const { name, email, password, cookie } = registered;
  const session = rpc(cookie);
  const viewer = await session.me();
  assert.ok(viewer?.id);
  assert.ok(viewer.createdAt && !Number.isNaN(Date.parse(viewer.createdAt)));
  assert.deepEqual(viewer, {
    id: viewer.id,
    name,
    email,
    emailVerified: false,
    hasPassword: true,
    createdAt: viewer.createdAt,
  });

  const signOut = await post("sign-out", {}, cookie);
  assert.equal(signOut.status, 200);
  assert.equal(await session.me(), null, "signing out must revoke the previous cookie");

  const wrong = await post("sign-in/email", { email, password: password + "!" });
  assert.equal(wrong.status, 401);

  const signIn = await post("sign-in/email", { email, password });
  assert.equal(signIn.status, 200);
  assert.ok(!("token" in (await signIn.json())));
  assert.deepEqual(await rpc(sessionCookie(signIn)).me(), viewer);
});

test("browser JSON omits credentials and session management only accepts RPC requests", async ({
  client: { api, post },
  registered: { cookie },
}) => {
  const get = (path: string) =>
    api(new Request(origin + "/api/auth/" + path, { headers: { cookie } }));
  const current = await get("get-session");
  const data = await current.json();
  assert.ok(data.session.id && !("token" in data.session));
  assert.ok(!current.headers.has("set-auth-token"));
  for (const path of ["list-sessions", "account-info"]) {
    assert.equal((await get(path)).status, 404);
  }
  for (const path of [
    "get-access-token",
    "refresh-token",
    "update-session",
    "revoke-session",
    "revoke-sessions",
    "revoke-other-sessions",
  ]) {
    assert.equal((await post(path, {}, cookie)).status, 404);
  }
});

test("sign-out and RPC report a failed deletion even after expiring the browser cookie", async ({
  database,
  client: { post, rpc },
  registered: { cookie },
}) => {
  const client = rpc(cookie);
  const current = (await client.sessions.list()).find((row) => row.current);
  assert.ok(current);
  const sessionId = current.id;
  const unblock = await blockSessionDeletion(database);
  const response = await post("sign-out", {}, cookie);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "SESSION_REVOCATION_FAILED");
  assert.ok(
    response.headers.getSetCookie().some((value) => value.startsWith("kipivo.session_token=;")),
  );
  assert.ok(await client.me());
  const revocation = rpc(cookie, (reply) => {
    assert.equal(reply.status, 503);
    assert.ok(
      reply.headers.getSetCookie().some((value) => value.startsWith("kipivo.session_token=;")),
    );
  });
  await assert.rejects(() => revocation.sessions.revoke({ sessionId }), isSessionRevocationError);
  assert.ok(await client.me());
  await unblock();
  assert.deepEqual(await client.sessions.revoke({ sessionId }), { current: true });
  assert.equal(await client.me(), null);
});

test("revoke others counts only the other active sessions", async ({
  database,
  client: { rpc, post },
  registered: { email, password, cookie },
}) => {
  const client = rpc(cookie);
  await post("sign-in/email", { email, password });
  const stale = (await client.sessions.list()).find((row) => !row.current);
  assert.ok(stale);
  await database.exec(
    `UPDATE "session" SET expires_at = NOW() - INTERVAL '1 day' WHERE id = '${stale.id}'`,
  );
  const other = sessionCookie(await post("sign-in/email", { email, password }));
  assert.equal((await client.sessions.list()).filter((row) => !row.current).length, 1);
  assert.deepEqual(await client.sessions.revokeOthers(), { count: 1 });
  assert.equal(await rpc(other).me(), null);
  assert.deepEqual(await client.sessions.revokeOthers(), { count: 0 });
  assert.ok(await client.me());
});

test("account management, session revocation, OAuth linking and email flows work end to end", async ({
  database,
}) => {
  const outbox: AuthEmailMessage[] = [];
  const api = createApi(database.db, {
    baseURL: origin,
    secret: randomBytes(32).toString("base64url"),
    socialProviders: {
      github: { clientId: "gh-client", clientSecret: "gh-secret" },
      google: { clientId: "google-client", clientSecret: "google-secret" },
    },
    async sendEmail(message) {
      outbox.push(message);
    },
  });

  function authRequest(path: string, data?: object, headers: Record<string, string> = {}) {
    return api(
      new Request(origin + "/api/auth/" + path, {
        method: data ? "POST" : "GET",
        headers: { origin, "content-type": "application/json", ...headers },
        body: data ? JSON.stringify(data) : undefined,
      }),
    );
  }

  const rpc = rpcFor(api);

  assert.deepEqual(await rpc().authCapabilities(), {
    providers: ["github", "google"],
    email: true,
  });

  await assert.rejects(() => rpc().sessions.list(), { code: "UNAUTHORIZED" });

  // 1. Sign up triggers email verification; verify link marks emailVerified = true.
  const password = randomBytes(24).toString("base64url");
  const signUp = await authRequest("sign-up/email", {
    name: "Ada",
    email: "ada@example.test",
    password,
    callbackURL: "/?verified=1",
  });
  assert.equal(signUp.status, 200);
  const browserCookie = sessionCookie(signUp);
  const verifyEmail = outbox.find((item) => item.kind === "verify-email");
  assert.ok(verifyEmail && verifyEmail.to === "ada@example.test");

  const verifiedResponse = await api(
    new Request(verifyEmail.url, { headers: { cookie: browserCookie } }),
  );
  assert.equal(verifiedResponse.status, 302);
  assert.equal(verifiedResponse.headers.get("location"), "/?verified=1");
  assert.equal((await rpc(browserCookie).me())?.emailVerified, true);

  // 2. Profile update & change password with revokeOtherSessions.
  const update = await authRequest(
    "update-user",
    { name: "Ada Lovelace" },
    { cookie: browserCookie },
  );
  assert.equal(update.status, 200);
  assert.equal((await rpc(browserCookie).me())?.name, "Ada Lovelace");

  // Create a second session (simulating another device) and a second user for IDOR checks.
  const secondSignIn = await authRequest("sign-in/email", {
    email: "ada@example.test",
    password,
  });
  const otherDeviceCookie = sessionCookie(secondSignIn);

  const graceSignUp = await authRequest("sign-up/email", {
    name: "Grace",
    email: "grace@example.test",
    password: randomBytes(24).toString("base64url"),
  });
  const graceCookie = sessionCookie(graceSignUp);
  const graceSessions = await rpc(graceCookie).sessions.list();
  assert.equal(graceSessions.length, 1);

  const sessions = await rpc(browserCookie).sessions.list();
  assert.equal(sessions.length, 2);
  assert.equal(sessions.filter((item) => item.current).length, 1);
  // Raw session tokens must never cross the RPC boundary.
  for (const item of sessions) {
    assert.equal("token" in item, false);
  }

  // Cross-user session revocation is rejected.
  await assert.rejects(
    () => rpc(browserCookie).sessions.revoke({ sessionId: graceSessions[0]!.id }),
    { code: "NOT_FOUND" },
  );
  assert.ok(await rpc(graceCookie).me());

  // Revoke the other device session remotely.
  const otherSession = sessions.find((item) => !item.current)!;
  assert.deepEqual(await rpc(browserCookie).sessions.revoke({ sessionId: otherSession.id }), {
    current: false,
  });
  assert.equal(await rpc(otherDeviceCookie).me(), null);

  // Sign in a third session, then change password revoking other sessions.
  const thirdDeviceCookie = sessionCookie(
    await authRequest("sign-in/email", { email: "ada@example.test", password }),
  );
  const nextPassword = randomBytes(24).toString("base64url");
  const changed = await authRequest(
    "change-password",
    { currentPassword: password, newPassword: nextPassword, revokeOtherSessions: true },
    { cookie: browserCookie },
  );
  assert.equal(changed.status, 200);
  assert.ok(!("token" in (await changed.json())));
  const rotatedCookie = sessionCookie(changed);
  assert.equal(await rpc(thirdDeviceCookie).me(), null);
  assert.equal((await rpc(rotatedCookie).me())?.name, "Ada Lovelace");

  // 3. OAuth social sign-in & link-social initiation, plus account unlink guardrails.
  const socialStart = await authRequest("sign-in/social", {
    provider: "github",
    callbackURL: "/",
    disableRedirect: true,
  });
  assert.equal(socialStart.status, 200);
  const socialJson = await socialStart.json();
  assert.match(socialJson.url, /^https:\/\/github\.com\/login\/oauth\/authorize\?/);

  const linkStart = await authRequest(
    "link-social",
    { provider: "google", callbackURL: "/", disableRedirect: true },
    { cookie: rotatedCookie },
  );
  assert.equal(linkStart.status, 200);
  const linkJson = await linkStart.json();
  assert.match(linkJson.url, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);

  const accountsResponse = await authRequest("list-accounts", undefined, { cookie: rotatedCookie });
  assert.equal(accountsResponse.status, 200);
  const accounts = (await accountsResponse.json()) as Array<{ id: string; providerId: string }>;
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0]!.providerId, "credential");
  // Cannot unlink the only login method.
  const unlinkLast = await authRequest(
    "unlink-account",
    { accountId: accounts[0]!.id },
    { cookie: rotatedCookie },
  );
  assert.equal(unlinkLast.status, 400);

  // Insert a secondary linked OAuth account and verify unlinking works (and cross-user fails).
  const linkedRowId = randomUUID();
  const adaViewer = (await rpc(rotatedCookie).me())!;
  await database.exec(
    `INSERT INTO "account" ("id", "account_id", "provider_id", "user_id") VALUES ('${linkedRowId}', 'gh-123', 'github', '${adaViewer.id}')`,
  );
  const crossUnlink = await authRequest(
    "unlink-account",
    { accountId: linkedRowId },
    { cookie: graceCookie },
  );
  assert.equal(crossUnlink.status, 400);
  const unlinked = await authRequest(
    "unlink-account",
    { accountId: linkedRowId },
    { cookie: rotatedCookie },
  );
  assert.equal(unlinked.status, 200);

  // 4. Password reset revokes existing sessions and updates credentials.
  const resetReq = await authRequest("request-password-reset", {
    email: "ada@example.test",
    redirectTo: "/reset-password",
  });
  assert.equal(resetReq.status, 200);
  const resetEmail = outbox.find((item) => item.kind === "reset-password");
  assert.ok(resetEmail);
  const resetCallback = await api(new Request(resetEmail.url));
  assert.equal(resetCallback.status, 302);
  const resetLocation = new URL(resetCallback.headers.get("location")!);
  assert.equal(resetLocation.pathname, "/reset-password");
  const resetToken = resetLocation.searchParams.get("token");
  assert.ok(resetToken);

  const finalPassword = randomBytes(24).toString("base64url");
  const resetDone = await authRequest("reset-password", {
    newPassword: finalPassword,
    token: resetToken,
  });
  assert.equal(resetDone.status, 200);
  assert.equal(await rpc(rotatedCookie).me(), null, "password reset must revoke existing sessions");
  assert.equal(
    (await authRequest("sign-in/email", { email: "ada@example.test", password: finalPassword }))
      .status,
    200,
  );

  // 5. Magic link creates a verified passwordless user, is single-use, and supports setPassword.
  const magicReq = await authRequest("sign-in/magic-link", {
    email: "magic@example.test",
    callbackURL: "/",
    errorCallbackURL: "/",
  });
  assert.equal(magicReq.status, 200);
  const magicEmail = outbox.find((item) => item.kind === "magic-link");
  assert.ok(magicEmail && magicEmail.to === "magic@example.test");
  // Token must be stored hashed in DB rather than plaintext.
  const rawMagicToken = new URL(magicEmail.url).searchParams.get("token")!;
  const verificationRows = (await database.db.execute(
    `SELECT identifier FROM "verification" WHERE identifier LIKE 'magic-link:%'`,
  )) as { rows: Array<{ identifier: string }> };
  assert.ok(verificationRows.rows.length > 0);
  assert.equal(
    verificationRows.rows.some((row) => String(row.identifier).includes(rawMagicToken)),
    false,
  );

  const magicVerify = await api(new Request(magicEmail.url));
  assert.equal(magicVerify.status, 302);
  assert.equal(magicVerify.headers.get("location"), origin + "/");
  const magicCookie = sessionCookie(magicVerify);
  const magicViewer = await rpc(magicCookie).me();
  assert.equal(magicViewer?.email, "magic@example.test");
  assert.equal(magicViewer?.emailVerified, true);
  assert.equal(magicViewer?.hasPassword, false);

  // Replaying the same magic link fails.
  const magicReplay = await api(new Request(magicEmail.url));
  assert.equal(magicReplay.status, 302);
  assert.match(magicReplay.headers.get("location")!, /error=INVALID_TOKEN/);

  // Passwordless user can add a password once.
  const addedPassword = randomBytes(24).toString("base64url");
  assert.deepEqual(await rpc(magicCookie).account.setPassword({ newPassword: addedPassword }), {
    status: true,
  });
  assert.equal((await rpc(magicCookie).me())?.hasPassword, true);
  await assert.rejects(() => rpc(magicCookie).account.setPassword({ newPassword: addedPassword }), {
    code: "BAD_REQUEST",
  });

  // Revoking current session via RPC clears session and returns current: true.
  const magicSessions = await rpc(magicCookie).sessions.list();
  assert.equal(magicSessions.length, 1);
  assert.deepEqual(await rpc(magicCookie).sessions.revoke({ sessionId: magicSessions[0]!.id }), {
    current: true,
  });
  assert.equal(await rpc(magicCookie).me(), null);
});

databaseTest(
  "relay ticket issuance requires a session and configured relay",
  async ({ database }) => {
    const authSecret = randomBytes(32).toString("base64url");
    const unconfigured = createApi(database.db, {
      baseURL: origin,
      secret: authSecret,
    });
    const relaySecret = randomBytes(32).toString("base64url");
    const configured = createApi(database.db, {
      baseURL: origin,
      secret: authSecret,
      relay: { url: "wss://relay.example.test", ticketSecret: relaySecret },
    });

    const rpc = rpcFor(configured);
    const unconfiguredRpc = rpcFor(unconfigured);
    assert.equal((await rpc().capabilities()).relay, true);
    await assert.rejects(() => rpc().relay.createTicket(), { code: "UNAUTHORIZED" });

    const signUp = await configured(
      new Request(origin + "/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({
          name: "Relay User",
          email: "relay@example.test",
          password: randomBytes(24).toString("base64url"),
        }),
      }),
    );
    assert.equal(signUp.status, 200);
    const cookie = sessionCookie(signUp);
    const viewer = (await rpc(cookie).me())!;

    await assert.rejects(() => unconfiguredRpc(cookie).relay.createTicket(), {
      code: "SERVICE_UNAVAILABLE",
    });

    const issued = await rpc(cookie).relay.createTicket();
    assert.equal(issued.url, "wss://relay.example.test/ws");
    const claims = await verifyRelayTicket(issued.ticket, relaySecret);
    assert.equal(claims?.sub, viewer.id);
    assert.equal(claims?.role, "web");
  },
);

test("preferences RPC loads defaults, updates, resets and rejects anonymous callers", async ({
  client: { rpc },
  registered: { cookie },
}) => {
  await assert.rejects(() => rpc().preferences.get(), { code: "UNAUTHORIZED" });
  await assert.rejects(() => rpc().preferences.update({ theme: "dark" }), {
    code: "UNAUTHORIZED",
  });
  await assert.rejects(() => rpc().preferences.reset(), { code: "UNAUTHORIZED" });

  const session = rpc(cookie);
  const initial = await session.preferences.get();
  assert.deepEqual(initial, {
    locale: "system",
    theme: "system",
    sendKey: "enter",
    expandTools: false,
    terminalFontSize: 12,
    customInstructions: "",
    updatedAt: "",
  });

  const updated = await session.preferences.update({
    locale: "zh-CN",
    theme: "dark",
    sendKey: "modEnter",
    expandTools: true,
    terminalFontSize: 15,
    customInstructions: "  Keep answers concise.  ",
  });
  assert.equal(updated.locale, "zh-CN");
  assert.equal(updated.theme, "dark");
  assert.equal(updated.sendKey, "modEnter");
  assert.equal(updated.expandTools, true);
  assert.equal(updated.terminalFontSize, 15);
  assert.equal(updated.customInstructions, "Keep answers concise.");
  assert.ok(updated.updatedAt && !Number.isNaN(Date.parse(updated.updatedAt)));

  const reloaded = await session.preferences.get();
  assert.deepEqual(reloaded, updated);

  const reset = await session.preferences.reset();
  assert.equal(reset.locale, "system");
  assert.equal(reset.theme, "system");
  assert.equal(reset.sendKey, "enter");
  assert.equal(reset.expandTools, false);
  assert.equal(reset.terminalFontSize, 12);
  assert.equal(reset.customInstructions, "");
  assert.ok(reset.updatedAt);
});

test("account deletion requires matching email and password and cascades user data", async ({
  client: { post, rpc },
  registered: { cookie, email, password },
}) => {
  await assert.rejects(() => rpc().account.delete({ confirmEmail: email }), {
    code: "UNAUTHORIZED",
  });

  const session = rpc(cookie);
  await session.preferences.update({ theme: "dark" });

  await assert.rejects(
    () => session.account.delete({ confirmEmail: "other@example.com", password }),
    {
      code: "BAD_REQUEST",
    },
  );
  await assert.rejects(() => session.account.delete({ confirmEmail: email, password: "wrong" }), {
    code: "INVALID_PASSWORD",
  });

  let clearedCookies: string[] = [];
  const deletingRpc = rpc(cookie, (res) => {
    clearedCookies = res.headers.getSetCookie();
  });
  const deleted = await deletingRpc.account.delete({
    confirmEmail: email.toUpperCase(),
    password,
  });
  assert.deepEqual(deleted, { status: true });
  assert.ok(clearedCookies.some((c) => c.startsWith("kipivo.session_token=")));
  assert.equal(await session.me(), null);
  assert.equal((await post("sign-in/email", { email, password })).status, 401);
});

databaseTest(
  "passwordless account deletion requires a fresh session and purges magic-link verification rows",
  async ({ database }) => {
    const outbox: AuthEmailMessage[] = [];
    const api = createApi(database.db, {
      baseURL: origin,
      secret: randomBytes(32).toString("base64url"),
      sendEmail: async (message) => {
        outbox.push(message);
      },
    });
    const rpc = rpcFor(api);

    const email = "oauth-delete@example.test";
    const sendMagic = async () =>
      api(
        new Request(origin + "/api/auth/sign-in/magic-link", {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ email, callbackURL: "/" }),
        }),
      );
    assert.equal((await sendMagic()).status, 200);
    const verifyRes = await api(new Request(outbox[0]!.url));
    const cookie = sessionCookie(verifyRes);

    // Issue another pending magic link so a hashed verification row exists in DB.
    assert.equal((await sendMagic()).status, 200);
    const beforeRows = (await database.db.execute(
      `SELECT count(*)::int AS c FROM "verification" WHERE value ILIKE '%oauth-delete@example.test%'`,
    )) as { rows: Array<{ c: number }> };
    assert.ok((beforeRows.rows[0]?.c ?? 0) >= 1);

    // Backdate session creation beyond 24h: passwordless delete must demand fresh sign-in.
    await database.exec(`UPDATE "session" SET "created_at" = NOW() - INTERVAL '2 days'`);
    await assert.rejects(() => rpc(cookie).account.delete({ confirmEmail: email }), {
      code: "UNAUTHORIZED",
    });

    // Restore fresh session timestamp: delete succeeds and cleans up verification rows.
    await database.exec(`UPDATE "session" SET "created_at" = NOW()`);
    assert.deepEqual(await rpc(cookie).account.delete({ confirmEmail: email }), { status: true });

    const afterRows = (await database.db.execute(
      `SELECT count(*)::int AS c FROM "verification" WHERE value ILIKE '%oauth-delete@example.test%'`,
    )) as { rows: Array<{ c: number }> };
    assert.equal(afterRows.rows[0]?.c, 0);
  },
);
