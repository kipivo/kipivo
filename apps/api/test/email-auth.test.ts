import { expect, test } from "bun:test";
import type { LogRecord } from "../src/observability";
import { harness, post, rpc } from "./harness";

const email = "member@example.test";
const password = "fixture-password-before-login";
const signUp = (url: URL, address = email, secret = password) =>
  post(url, "/api/auth/sign-up/email", { email: address, password: secret, name: "Member" });
const signIn = (url: URL) => post(url, "/api/auth/sign-in/email", { email, password });

async function withAuthEnvironment<T>(
  env: Record<string, string | undefined>,
  start: () => Promise<T>,
) {
  const original = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  function apply(values: typeof env) {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  try {
    apply(env);
    return await start();
  } finally {
    apply(original);
  }
}

test("email register creates a personal workspace, and email login and logout are audited", async () => {
  const records: LogRecord[] = [];
  const app = await withAuthEnvironment(
    { KIPIVO_ALLOW_SIGNUP: undefined, KIPIVO_ALLOWED_EMAILS: undefined },
    () => harness({ log: (record) => records.push(record) }),
  );
  try {
    const providers = await fetch(new URL("/api/auth/providers", app.url));
    expect(providers.headers.get("Cache-Control")).toBe("no-store");
    expect(await providers.json()).toEqual({
      github: false,
      emailPassword: true,
      passwordReset: false,
      allowSignup: true,
      devLogin: true,
    });
    const short = await signUp(app.url, email, "01234567890");
    expect(short.status).toBe(400);
    expect(await short.json()).toMatchObject({ code: "PASSWORD_TOO_SHORT" });
    const registered = await signUp(app.url);
    expect(registered.status).toBe(200);
    expect(await registered.json()).toMatchObject({ user: { email, emailVerified: false } });
    const cookie = registered.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    expect(await rpc(app.url, { cookie }).workspaces.list({})).toEqual([
      expect.objectContaining({ name: "Personal" }),
    ]);

    const loggedIn = await signIn(app.url);
    expect(loggedIn.status).toBe(200);
    const token = loggedIn.headers.get("set-auth-token");
    expect(token).toBeTruthy();
    const headers = { Authorization: `Bearer ${token}` };
    const signedOut = await fetch(new URL("/api/auth/sign-out", app.url), {
      method: "POST",
      headers,
    });
    expect(signedOut.status).toBe(200);
    const session = await fetch(new URL("/api/auth/get-session", app.url), { headers });
    expect(await session.json()).toBeNull();

    const security = records.filter(({ category }) => category === "security_audit");
    expect(security).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: "email_signup", status: 400 }),
        expect.objectContaining({ event: "email_signup", status: 200 }),
        expect.objectContaining({ event: "email_login", status: 200 }),
        expect.objectContaining({ event: "logout", status: 200 }),
      ]),
    );
    for (const sensitive of [email, password, token!])
      expect(JSON.stringify(security)).not.toContain(sensitive);
  } finally {
    await app.close();
  }
});

test("disabling email signup leaves existing email login available", async () => {
  const app = await withAuthEnvironment(
    { KIPIVO_ALLOW_SIGNUP: "1", KIPIVO_ALLOWED_EMAILS: undefined },
    harness,
  );
  try {
    expect((await signUp(app.url)).status).toBe(200);
    const peer = await withAuthEnvironment({ KIPIVO_ALLOW_SIGNUP: "0" }, () => app.startPeer());
    const providers = await fetch(new URL("/api/auth/providers", peer.url));
    expect(await providers.json()).toMatchObject({ allowSignup: false });
    const blocked = await signUp(peer.url, "stranger@example.test");
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ code: "SIGNUP_DISABLED" });
    expect((await signIn(peer.url)).status).toBe(200);
  } finally {
    await app.close();
  }
});

test("email signup allowlist is case-insensitive and does not affect login", async () => {
  const app = await withAuthEnvironment(
    {
      KIPIVO_ALLOW_SIGNUP: "1",
      KIPIVO_ALLOWED_EMAILS: " other@example.test, MEMBER@Example.Test ,",
    },
    harness,
  );
  try {
    const blocked = await signUp(app.url, "stranger@example.test");
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ code: "SIGNUP_EMAIL_NOT_ALLOWED" });
    expect((await signUp(app.url, "Member@example.test")).status).toBe(200);
    expect((await signIn(app.url)).status).toBe(200);
    const peer = await withAuthEnvironment({ KIPIVO_ALLOWED_EMAILS: "other@example.test" }, () =>
      app.startPeer(),
    );
    expect((await signIn(peer.url)).status).toBe(200);
  } finally {
    await app.close();
  }
});

test("production rate limits failed email login and never enables Dev Login", async () => {
  const app = await withAuthEnvironment({ NODE_ENV: "production" }, harness);
  try {
    const providers = await fetch(new URL("/api/auth/providers", app.url));
    expect(await providers.json()).toMatchObject({ devLogin: false });
    expect((await post(app.url, "/api/auth/dev-login", { username: "fixture" })).status).toBe(404);
    for (let attempt = 0; attempt < 10; attempt++) expect((await signIn(app.url)).status).toBe(401);
    const limited = await signIn(app.url);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("x-retry-after")).toBeTruthy();
  } finally {
    await app.close();
  }
});
