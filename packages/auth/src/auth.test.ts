import assert from "node:assert/strict";
import test from "node:test";
import { createAuthClient, startNativeBrowserAuth } from "./client/index.js";
import {
  createKipivoAuth,
  InMemoryNativeAuthCodeStore,
  toKipivoAuthSession,
  verifyPkceS256,
} from "./server/index.js";
import { NATIVE_AUTH_CALLBACK_URL } from "./shared/index.js";

test("Desktop/Web/API native PKCE flow issues, verifies, and enforces single-use + state integrity", async () => {
  let now = Date.parse("2026-12-11T08:00:00.000Z");
  const codeStore = new InMemoryNativeAuthCodeStore(() => now);

  // Desktop initiates browser login on apps/web
  const pending = await startNativeBrowserAuth({
    webOrigin: "https://kipivo.dev",
    surface: "desktop",
  });
  assert.ok(pending.authorizeUrl.startsWith("https://kipivo.dev/desktop-sign-in?"));
  assert.equal(await verifyPkceS256(pending.pkce.codeVerifier, pending.pkce.codeChallenge), true);

  // apps/api issues short-lived single-use authorization code after user signs in on apps/web
  const issued = await codeStore.issue({
    userId: "usr_01",
    surface: "desktop",
    codeChallenge: pending.pkce.codeChallenge,
    redirectUri: pending.redirectUri,
  });

  // Tampered state is rejected on Desktop callback
  const tampered = pending.completeCallback(
    `${NATIVE_AUTH_CALLBACK_URL}?code=${issued.code}&state=wrong-state`,
  );
  assert.equal(tampered.ok, false);

  // Valid callback succeeds and extracts code + PKCE verifier
  const completed = pending.completeCallback(
    `${NATIVE_AUTH_CALLBACK_URL}?code=${issued.code}&state=${pending.pkce.state}`,
  );
  assert.equal(completed.ok, true);

  // Exchange on apps/api succeeds once
  const consumed = await codeStore.consume({
    code: completed.code,
    codeVerifier: completed.codeVerifier,
    redirectUri: pending.redirectUri,
    surface: "desktop",
  });
  assert.equal(consumed.ok, true);
  assert.equal(consumed.userId, "usr_01");

  // Replaying the same authorization code fails immediately
  const replay = await codeStore.consume({
    code: completed.code,
    codeVerifier: completed.codeVerifier,
    redirectUri: pending.redirectUri,
    surface: "desktop",
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, "INVALID_CODE");

  // Expired code fails cleanly
  const expiring = await codeStore.issue({
    userId: "usr_02",
    surface: "desktop",
    codeChallenge: pending.pkce.codeChallenge,
    redirectUri: pending.redirectUri,
    ttlMs: 1_000,
  });
  now += 2_000;
  const expiredRes = await codeStore.consume({
    code: expiring.code,
    codeVerifier: pending.pkce.codeVerifier,
    redirectUri: pending.redirectUri,
    surface: "desktop",
  });
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.code, "CODE_EXPIRED");
});

test("createAuthClient handles email sign-up, sign-in, and device revocation", async () => {
  const requests: string[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    requests.push(`${init?.method ?? "GET"} ${url}`);
    if (url.endsWith("/api/auth/sign-up/email") || url.endsWith("/api/auth/sign-in/email")) {
      return new Response(
        JSON.stringify({
          sessionId: "sess_1",
          expiresAt: "2026-12-12T08:00:00.000Z",
          user: {
            id: "usr_1",
            email: "dev@kipivo.dev",
            name: "Kipivo Dev",
            emailVerified: true,
            createdAt: "2026-12-11T08:00:00.000Z",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/api/auth/devices/")) {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const client = createAuthClient({
    apiBaseUrl: "https://api.kipivo.dev",
    fetchImpl: mockFetch,
    getAccessToken: () => "tok_123",
  });

  const session = await client.signUpWithEmail({
    email: "dev@kipivo.dev",
    password: "super-strong-password",
    name: "Kipivo Dev",
  });
  assert.equal(session.user.email, "dev@kipivo.dev");

  await client.revokeDevice("dev_lost_01");
  assert.equal(requests.length, 2);
  assert.equal(requests[1], "DELETE https://api.kipivo.dev/api/auth/devices/dev_lost_01");
});

test("createKipivoAuth runs Better Auth email/password, bearer session, and magic link verification natively", async () => {
  let capturedMagicToken = "";
  const auth = createKipivoAuth({
    baseURL: "http://auth.local",
    secret: "kipivo-unit-test-better-auth-secret-32chars",
    trustedOrigins: ["http://auth.local"],
    async onSendMagicLink({ token }) {
      capturedMagicToken = token;
    },
  });

  const signUp = await auth.api.signUpEmail({
    body: {
      email: "ba-user@kipivo.com",
      password: "better-auth-password-2026",
      name: "BA User",
    },
    returnHeaders: true,
  });
  const bearerToken = signUp.headers.get("set-auth-token") ?? signUp.response.token;
  assert.ok(bearerToken);

  const sessionRes = await auth.api.getSession({
    headers: new Headers({ authorization: `Bearer ${bearerToken}` }),
  });
  const mapped = toKipivoAuthSession(sessionRes);
  assert.equal(mapped?.user.email, "ba-user@kipivo.com");

  await auth.api.signInMagicLink({
    body: { email: "ba-magic@kipivo.com", name: "BA Magic" },
    headers: new Headers(),
  });
  assert.ok(capturedMagicToken.length > 10);

  const verified = await auth.api.magicLinkVerify({
    query: { token: capturedMagicToken },
    headers: new Headers(),
    returnHeaders: true,
  });
  assert.equal(verified.response?.user.email, "ba-magic@kipivo.com");
  assert.equal(verified.response?.user.emailVerified, true);
});

test("Google OAuth requires verified email for new accounts", async (t) => {
  const baseURL = "http://localhost:3001";
  const auth = createKipivoAuth({
    baseURL,
    secret: "unit-test-only-authentication-signing-secret",
    socialProviders: { google: { clientId: "client", clientSecret: "secret" } },
  });
  const provider = (await auth.$context).socialProviders.find((p) => p.id === "google");
  assert.ok(provider);
  let verified = false;
  t.mock.method(provider, "validateAuthorizationCode", async () => ({ accessToken: "mock" }));
  t.mock.method(provider, "getUserInfo", async () => ({
    user: { id: "google-test", name: "Test", email: "test@example.org", emailVerified: verified },
    data: { sub: "google-test" },
  }));
  const callbackURL = baseURL + "/success";
  async function login() {
    const { response, headers } = await auth.api.signInSocial({
      body: { provider: "google", callbackURL, disableRedirect: true },
      headers: new Headers(),
      returnHeaders: true,
    });
    const state = new URL(response.url!).searchParams.get("state");
    assert.ok(state);
    const cookie = headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const result = await auth.handler(
      new Request(
        baseURL + "/api/auth/callback/google?code=test&state=" + encodeURIComponent(state),
        { headers: { cookie } },
      ),
    );
    return result.headers.get("location");
  }
  assert.notEqual(await login(), callbackURL);
  verified = true;
  assert.equal(await login(), callbackURL);
});
