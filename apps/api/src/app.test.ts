import { createHash, randomBytes } from "node:crypto";
import { afterAll, expect, test, vi } from "vitest";
import { openDatabase, type Database } from "@kipivo/db";
import * as schema from "@kipivo/db/schema";
import { eq, openTestDatabase } from "@kipivo/db/testing";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createApi } from "./app";
import type { ApiClient } from "./rpc";

const origin = "http://127.0.0.1:3001";
const client = await openTestDatabase();
afterAll(() => client.close());

const secret = crypto.randomUUID();
const api = createApi(client.db, origin, secret);

function request(path: string, body?: object, cookie = "", from = origin, handler = api) {
  const headers = new Headers({ origin: from });
  if (body) headers.set("content-type", "application/json");
  if (cookie) headers.set("cookie", cookie);
  return handler(
    new Request(`${origin}/api/auth/${path}`, {
      method: body ? "POST" : "GET",
      headers,
      body: JSON.stringify(body),
    }),
  );
}

function rpcClient(
  cookie = "",
  onResponse?: (response: Response) => void,
  handler = api,
): ApiClient {
  const link = new RPCLink({
    origin,
    url: "/api/rpc",
    headers: { origin, ...(cookie ? { cookie } : {}) },
    fetch: async (url, init) => {
      const response = await handler(new Request(url, init));
      onResponse?.(response);
      return response;
    },
  });
  return createORPCClient(link);
}

async function expectUnauthorized(rpc: ApiClient) {
  await expect(rpc.me()).rejects.toMatchObject({
    code: "UNAUTHORIZED",
    cause: { response: { status: 401 } },
  });
}

function cookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .join("; ");
}

test("Hono serves health and keeps unknown routes out of auth and RPC", async () => {
  const health = await api(new Request(`${origin}/api/health`));
  expect(health.status).toBe(200);
  expect(await health.json()).toEqual({ ok: true });
  for (const path of [
    "/",
    "/api/rpc/unknown",
    "/api/rpc-other/me",
    "/api/auth-other/get-session",
  ]) {
    const response = await api(
      new Request(origin + path, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
      }),
    );
    expect(response.status).toBe(404);
  }
});

test("RPC requires a valid Better Auth session", async () => {
  await expectUnauthorized(rpcClient());
  const response = await api(
    new Request(`${origin}/api/rpc/me`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ json: null }),
    }),
  );
  expect(response.status).toBe(401);
});

test("rejects missing credentials and insecure public origins", () => {
  expect(() => openDatabase(undefined)).toThrow("DATABASE_URL");
  expect(() => createApi(client.db, origin, undefined)).toThrow("BETTER_AUTH_SECRET");
  expect(() => createApi(client.db, undefined, secret)).toThrow("BETTER_AUTH_URL");
  expect(() => createApi(client.db, origin, "too short")).toThrow("BETTER_AUTH_SECRET");
  expect(() => createApi(client.db, "http://example.com", secret)).toThrow("BETTER_AUTH_URL");
});

test("the local preview origin works only with its paired loopback API", async () => {
  const preview = "http://127.0.0.1:5173";
  const signup = await request(
    "sign-up/email",
    {
      name: "Preview",
      email: crypto.randomUUID() + "@example.com",
      password: crypto.randomUUID(),
    },
    "",
    preview,
  );
  expect(signup.ok).toBe(true);
  const cookie = cookies(signup);
  expect((await request("sign-out", {}, cookie, "http://127.0.0.1:5174")).status).toBe(403);
  const deployed = createApi(client.db, "https://api.example.com", secret);
  expect((await request("sign-out", {}, cookie, preview, deployed)).status).toBe(403);
  expect((await request("get-session", undefined, cookie)).ok).toBe(true);
  expect((await request("sign-out", {}, cookie, preview)).ok).toBe(true);
});

test("email sign-up, password sign-in and session revocation", async () => {
  const email = `${crypto.randomUUID()}@example.com`;
  const credentials = { email, password: crypto.randomUUID() };
  const signup = await request("sign-up/email", { ...credentials, name: "Test" });
  expect(signup.ok).toBe(true);
  const initialCookie = cookies(signup);
  expect(initialCookie.length).toBeGreaterThan(0);
  expect((await request("sign-out", {}, initialCookie)).ok).toBe(true);
  const invalid = await request("sign-in/email", { email, password: crypto.randomUUID() });
  expect(invalid.status).toBe(401);
  const login = await request("sign-in/email", credentials);
  expect(login.ok).toBe(true);
  const cookie = cookies(login);
  expect(cookie.length).toBeGreaterThan(0);
  const session = await request("get-session", undefined, cookie);
  expect((await session.json()).user.email).toBe(email);
  const rpc = rpcClient(cookie);
  const me = await rpc.me();
  expect(me).toEqual({ id: expect.any(String), name: "Test", email });
  const crossOrigin = await request("sign-out", {}, cookie, "https://untrusted.example");
  expect(crossOrigin.status).toBe(403);
  const active = await request("get-session", undefined, cookie);
  expect((await active.json()).user.email).toBe(email);
  expect((await request("sign-out", {}, cookie)).ok).toBe(true);
  const loggedOut = await request("get-session", undefined, cookie);
  expect(await loggedOut.json()).toBeNull();
  await expectUnauthorized(rpc);
});

function createFaultyDb(db: Database, getFailTable: () => unknown, onFault: () => void): Database {
  const wrap = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(obj, prop, receiver) {
        if (prop === "transaction") {
          return (cb: (tx: unknown) => Promise<unknown>, ...rest: unknown[]) =>
            (
              obj as unknown as { transaction: (...args: unknown[]) => Promise<unknown> }
            ).transaction((tx: unknown) => cb(wrap(tx as object)), ...rest);
        }
        if (prop === "insert") {
          return (table: unknown) => {
            if (table === getFailTable()) {
              onFault();
              throw new Error("injected insert failure");
            }
            return (obj as unknown as { insert: (t: unknown) => unknown }).insert(table);
          };
        }
        const value = Reflect.get(obj, prop, receiver);
        return typeof value === "function" ? value.bind(obj) : value;
      },
    });
  return wrap(db);
}

test.each([
  ["account", schema.account],
  ["session", schema.session],
] as const)(
  "registration rolls back completely when %s insert fails and allows retry with the same email",
  async (_stage, targetTable) => {
    let failTable: unknown = targetTable;
    let faultTriggered = false;
    const faultyApi = createApi(
      createFaultyDb(
        client.db,
        () => failTable,
        () => {
          faultTriggered = true;
        },
      ),
      origin,
      secret,
    );

    const email = `${crypto.randomUUID()}@example.com`;
    const credentials = { email, password: crypto.randomUUID() };

    const failed = await request(
      "sign-up/email",
      { ...credentials, name: "Rollback" },
      "",
      origin,
      faultyApi,
    );
    expect(faultTriggered).toBe(true);
    expect(failed.ok).toBe(false);
    expect(cookies(failed)).toBe("");

    const usersAfterFail = await client.db
      .select()
      .from(schema.user)
      .where(eq(schema.user.email, email));
    expect(usersAfterFail).toHaveLength(0);

    // Recovery: clear the fault and retry with the exact same email.
    failTable = null;
    const recovered = await request(
      "sign-up/email",
      { ...credentials, name: "Rollback" },
      "",
      origin,
      faultyApi,
    );
    expect(recovered.ok).toBe(true);
    const cookie = cookies(recovered);
    expect(cookie.length).toBeGreaterThan(0);

    const usersAfterRecovery = await client.db
      .select()
      .from(schema.user)
      .where(eq(schema.user.email, email));
    expect(usersAfterRecovery).toHaveLength(1);
    const accountsAfterRecovery = await client.db
      .select()
      .from(schema.account)
      .where(eq(schema.account.userId, usersAfterRecovery[0]!.id));
    expect(accountsAfterRecovery).toHaveLength(1);

    const me = await rpcClient(cookie, undefined, faultyApi).me();
    expect(me).toEqual({ id: usersAfterRecovery[0]!.id, name: "Rollback", email });
    expect((await request("sign-out", {}, cookie, origin, faultyApi)).ok).toBe(true);
  },
);

test("concurrent registrations for the same email commit only one identity", async () => {
  const email = `${crypto.randomUUID()}@example.com`;
  const firstPassword = crypto.randomUUID();
  const secondPassword = crypto.randomUUID();

  const [first, second] = await Promise.all([
    request("sign-up/email", { email, password: firstPassword, name: "First" }),
    request("sign-up/email", { email, password: secondPassword, name: "Second" }),
  ]);

  const results = [
    { response: first, password: firstPassword },
    { response: second, password: secondPassword },
  ];
  const winners = results.filter((r) => r.response.ok);
  const losers = results.filter((r) => !r.response.ok);
  expect(winners).toHaveLength(1);
  expect(losers).toHaveLength(1);
  expect(cookies(losers[0]!.response)).toBe("");

  const users = await client.db.select().from(schema.user).where(eq(schema.user.email, email));
  expect(users).toHaveLength(1);
  const accounts = await client.db
    .select()
    .from(schema.account)
    .where(eq(schema.account.userId, users[0]!.id));
  expect(accounts).toHaveLength(1);

  expect((await request("sign-in/email", { email, password: winners[0]!.password })).ok).toBe(true);
  expect((await request("sign-in/email", { email, password: losers[0]!.password })).status).toBe(
    401,
  );
});

async function signUpUser(name: string) {
  const email = `${crypto.randomUUID()}@example.com`;
  const signup = await request("sign-up/email", {
    email,
    password: crypto.randomUUID(),
    name,
  });
  expect(signup.ok).toBe(true);
  const cookie = cookies(signup);
  const [userRow] = await client.db.select().from(schema.user).where(eq(schema.user.email, email));
  expect(userRow).toBeDefined();
  return { id: userRow!.id, email, name, cookie };
}

function parseMaxAgeSeconds(setCookieHeader: string) {
  const match = /(?:^|;\s*)Max-Age=(\d+)/i.exec(setCookieHeader);
  return match ? Number(match[1]) : undefined;
}

test("RPC forwards renewed Set-Cookie headers without cross-user bleed or needless rotation", async () => {
  const [directUser, rpcUser, freshUser] = await Promise.all([
    signUpUser("Direct Aged"),
    signUpUser("RPC Aged"),
    signUpUser("Fresh"),
  ]);

  // Fresh control: outside the renewal window -> 0 Set-Cookie headers, DB expiry unchanged.
  const [freshBefore] = await client.db
    .select()
    .from(schema.session)
    .where(eq(schema.session.userId, freshUser.id));
  const freshSetCookies: string[] = [];
  const freshMe = await rpcClient(freshUser.cookie, (res) => {
    freshSetCookies.push(...res.headers.getSetCookie());
  }).me();
  expect(freshMe).toEqual({ id: freshUser.id, name: freshUser.name, email: freshUser.email });
  expect(freshSetCookies).toHaveLength(0);
  const [freshAfter] = await client.db
    .select()
    .from(schema.session)
    .where(eq(schema.session.userId, freshUser.id));
  expect(freshAfter!.expiresAt.getTime()).toBe(freshBefore!.expiresAt.getTime());

  // Age both directUser and rpcUser sessions to 2 days remaining (inside default 7d / 1d renewal window).
  const twoDaysMs = 2 * 24 * 60 * 60 * 1000;
  const agedExpiry = new Date(Date.now() + twoDaysMs);
  await client.db
    .update(schema.session)
    .set({ expiresAt: agedExpiry })
    .where(eq(schema.session.userId, directUser.id));
  await client.db
    .update(schema.session)
    .set({ expiresAt: agedExpiry })
    .where(eq(schema.session.userId, rpcUser.id));

  // Direct get-session renewal vs RPC me() renewal.
  const directRes = await request("get-session", undefined, directUser.cookie);
  expect(directRes.ok).toBe(true);
  const directSetCookies = directRes.headers.getSetCookie();
  expect(directSetCookies.length).toBeGreaterThan(0);

  const rpcSetCookies: string[] = [];
  const rpcMe = await rpcClient(rpcUser.cookie, (res) => {
    rpcSetCookies.push(...res.headers.getSetCookie());
  }).me();
  expect(rpcMe).toEqual({ id: rpcUser.id, name: rpcUser.name, email: rpcUser.email });
  expect(rpcSetCookies).toHaveLength(directSetCookies.length);

  const [directDbAfter] = await client.db
    .select()
    .from(schema.session)
    .where(eq(schema.session.userId, directUser.id));
  const [rpcDbAfter] = await client.db
    .select()
    .from(schema.session)
    .where(eq(schema.session.userId, rpcUser.id));

  const fourDaysMs = 4 * 24 * 60 * 60 * 1000;
  expect(directDbAfter!.expiresAt.getTime() - agedExpiry.getTime()).toBeGreaterThan(fourDaysMs);
  expect(rpcDbAfter!.expiresAt.getTime() - agedExpiry.getTime()).toBeGreaterThan(fourDaysMs);

  const rpcMaxAge = parseMaxAgeSeconds(rpcSetCookies[0]!);
  if (rpcMaxAge !== undefined) {
    expect(rpcMaxAge).toBeGreaterThan(6 * 24 * 60 * 60);
  }

  // Renewed cookie continues to authenticate, and parallel calls stay isolated per user.
  const renewedRpcCookie = rpcSetCookies.map((c) => c.split(";", 1)[0]).join("; ");
  const renewedDirectCookie = directSetCookies.map((c) => c.split(";", 1)[0]).join("; ");
  await client.db
    .update(schema.session)
    .set({ expiresAt: agedExpiry })
    .where(eq(schema.session.userId, directUser.id));
  await client.db
    .update(schema.session)
    .set({ expiresAt: agedExpiry })
    .where(eq(schema.session.userId, rpcUser.id));

  const jarA: string[] = [];
  const jarB: string[] = [];
  const [meA, meB] = await Promise.all([
    rpcClient(renewedDirectCookie, (res) => jarA.push(...res.headers.getSetCookie())).me(),
    rpcClient(renewedRpcCookie, (res) => jarB.push(...res.headers.getSetCookie())).me(),
  ]);
  expect(meA.id).toBe(directUser.id);
  expect(meB.id).toBe(rpcUser.id);
  expect(jarA.length).toBeGreaterThan(0);
  expect(jarB.length).toBeGreaterThan(0);
  expect(jarA[0]).not.toBe(jarB[0]);

  // Sign out and confirm replaying the renewed cookie fails with 401.
  expect((await request("sign-out", {}, renewedRpcCookie)).ok).toBe(true);
  await expectUnauthorized(rpcClient(renewedRpcCookie));
});

test("synced non-sensitive preferences require auth, detect revision conflicts, isolate users and support deletion", async () => {
  // Unauthenticated access must fail with 401.
  const unauth = await api(new Request(`${origin}/api/sync/preferences`));
  expect(unauth.status).toBe(401);

  const emailA = `${crypto.randomUUID()}@example.com`;
  const emailB = `${crypto.randomUUID()}@example.com`;
  const signUpA = await request("sign-up/email", {
    email: emailA,
    password: crypto.randomUUID(),
    name: "Sync A",
  });
  const signUpB = await request("sign-up/email", {
    email: emailB,
    password: crypto.randomUUID(),
    name: "Sync B",
  });
  const cookieA = cookies(signUpA);
  const cookieB = cookies(signUpB);

  const syncReq = (method: string, cookie: string, body?: unknown) =>
    api(
      new Request(`${origin}/api/sync/preferences`, {
        method,
        headers: {
          cookie,
          origin,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );

  // Rejected writes must not create a preference or refresh a session.
  for (const [method, path] of [
    ["PUT", "sync/preferences"],
    ["DELETE", "sync/preferences"],
    ["POST", "rpc/me"],
    ["PATCH", "sync/preferences"],
    ["POST", "rpc/future"],
  ] as const) {
    for (const [from, media, expected] of [
      [undefined, "application/json", 403],
      ["https://untrusted.example", "application/json", 403],
      ["null", "application/json", 403],
      [origin, "text/plain", 415],
      [origin, undefined, 415],
    ] as const) {
      const headers = new Headers({ cookie: cookieA });
      if (from) headers.set("origin", from);
      if (media) headers.set("content-type", media);
      const blocked = await api(
        new Request(`${origin}/api/${path}`, {
          method,
          headers,
          body: new TextEncoder().encode(JSON.stringify({ theme: "dark", expectedRevision: 0 })),
        }),
      );
      expect(blocked.status).toBe(expected);
      expect(blocked.headers.has("set-cookie")).toBe(false);
    }
  }
  // Initial state is unsynced.
  const initialA = await syncReq("GET", cookieA);
  expect(initialA.status).toBe(200);
  expect(await initialA.json()).toEqual({
    synced: false,
    theme: "system",
    revision: 0,
    updatedAt: null,
  });

  const preview = await api(
    new Request(`${origin}/api/sync/preferences`, {
      method: "PUT",
      headers: {
        cookie: cookieA,
        origin: "http://127.0.0.1:5173",
        "content-type": "application/json; charset=utf-8",
      },
      body: "{}",
    }),
  );
  expect(preview.status).toBe(400);
  // First PUT creates revision 1.
  const put1 = await syncReq("PUT", cookieA, { theme: "dark", expectedRevision: 0 });
  expect(put1.status).toBe(200);
  const state1 = (await put1.json()) as { synced: boolean; theme: string; revision: number };
  expect(state1.synced).toBe(true);
  expect(state1.theme).toBe("dark");
  expect(state1.revision).toBe(1);

  // Stale revision from another device returns 409 with current server state.
  const stale = await syncReq("PUT", cookieA, { theme: "light", expectedRevision: 0 });
  expect(stale.status).toBe(409);
  const conflictBody = (await stale.json()) as {
    error: string;
    current: { theme: string; revision: number };
  };
  expect(conflictBody.error).toBe("REVISION_CONFLICT");
  expect(conflictBody.current.theme).toBe("dark");
  expect(conflictBody.current.revision).toBe(1);

  // Matching revision advances to revision 2.
  const put2 = await syncReq("PUT", cookieA, { theme: "light", expectedRevision: 1 });
  expect(put2.status).toBe(200);
  const state2 = (await put2.json()) as { theme: string; revision: number };
  expect(state2.theme).toBe("light");
  expect(state2.revision).toBe(2);

  // User B does not see User A's preference.
  const initialB = await syncReq("GET", cookieB);
  expect(initialB.status).toBe(200);
  expect((await initialB.json()) as { synced: boolean }).toMatchObject({ synced: false });

  // Older client deleting without expectedRevision gets 400 with current state.
  const missingRevDel = await syncReq("DELETE", cookieA, {});
  expect(missingRevDel.status).toBe(400);

  // G3 tombstone sequence on a fresh account:
  // 1. Create dark at revision 0 -> dark at revision 1
  const createB = await syncReq("PUT", cookieB, { theme: "dark", expectedRevision: 0 });
  expect(createB.status).toBe(200);
  expect(
    (await createB.json()) as { synced: boolean; theme: string; revision: number },
  ).toMatchObject({
    synced: true,
    theme: "dark",
    revision: 1,
  });

  // 2. Delete at revision 1 -> sync off at revision 2 (tombstone retained)
  const delB = await syncReq("DELETE", cookieB, { expectedRevision: 1 });
  expect(delB.status).toBe(200);
  expect((await delB.json()) as { synced: boolean; theme: string; revision: number }).toMatchObject(
    {
      synced: false,
      theme: "system",
      revision: 2,
    },
  );

  // 3. Replay original create at revision 0 -> 409, still off at revision 2
  const replayCreate = await syncReq("PUT", cookieB, { theme: "dark", expectedRevision: 0 });
  expect(replayCreate.status).toBe(409);
  expect(
    ((await replayCreate.json()) as { current: { synced: boolean; revision: number } }).current,
  ).toMatchObject({
    synced: false,
    revision: 2,
  });

  // 4. Repeat stale delete at revision 1 -> 409, still off at revision 2
  const replayDel = await syncReq("DELETE", cookieB, { expectedRevision: 1 });
  expect(replayDel.status).toBe(409);
  expect(
    ((await replayDel.json()) as { current: { synced: boolean; revision: number } }).current,
  ).toMatchObject({
    synced: false,
    revision: 2,
  });

  // 5. Explicitly re-enable light at revision 2 -> light at revision 3
  const reenable = await syncReq("PUT", cookieB, { theme: "light", expectedRevision: 2 });
  expect(reenable.status).toBe(200);
  expect(
    (await reenable.json()) as { synced: boolean; theme: string; revision: number },
  ).toMatchObject({
    synced: true,
    theme: "light",
    revision: 3,
  });

  // 6. Deliver old delete (revision 1) after re-enabling -> 409, still light at revision 3
  const lateDel = await syncReq("DELETE", cookieB, { expectedRevision: 1 });
  expect(lateDel.status).toBe(409);
  expect(
    ((await lateDel.json()) as { current: { synced: boolean; theme: string; revision: number } })
      .current,
  ).toMatchObject({
    synced: true,
    theme: "light",
    revision: 3,
  });

  // Account A remains untouched at light revision 2.
  const checkA = await syncReq("GET", cookieA);
  expect(
    (await checkA.json()) as { synced: boolean; theme: string; revision: number },
  ).toMatchObject({
    synced: true,
    theme: "light",
    revision: 2,
  });
});

test("only the session owner can revoke another login from a trusted origin", async () => {
  const identity = { email: crypto.randomUUID() + "@example.com", password: crypto.randomUUID() };
  const first = cookies(await request("sign-up/email", { ...identity, name: "Devices" }));
  const second = cookies(await request("sign-in/email", identity));
  const other = await signUpUser("Separate");
  const current = (await (await request("get-session", undefined, first)).json()) as {
    session: { id: string };
  };
  const list = (await (await request("list-sessions", undefined, first)).json()) as {
    id: string;
    token: string;
  }[];
  expect(list.length).toBe(2);
  const target = list.find((s) => s.id !== current.session.id)!;
  const payload = { token: target.token };
  expect((await request("list-sessions")).ok).toBe(false);
  expect((await request("revoke-session", payload, first, "https://invalid.example")).ok).toBe(
    false,
  );
  await request("revoke-session", payload, other.cookie);
  expect((await rpcClient(second).me()).id).toBeDefined();
  expect((await request("revoke-session", payload, first)).ok).toBe(true);
  await expectUnauthorized(rpcClient(second));
  expect((await rpcClient(first).me()).id).toBeDefined();
});

test("mail is opt-in, signup verifies the address and password reset revokes old sessions", async () => {
  expect(await (await request("capabilities")).json()).toEqual({
    emailCodes: false,
    providers: [],
  });
  const sent = new Map<string, string>();
  const mailApi = createApi(client.db, origin, secret, async (email, code, kind) => {
    sent.set(kind + email, code);
  });
  const email = crypto.randomUUID() + "@example.invalid";
  const password = crypto.randomUUID();
  const call = (path: string, body?: object, cookie = "") =>
    request(path, body, cookie, origin, mailApi);
  expect(await (await call("capabilities")).json()).toEqual({ emailCodes: true, providers: [] });
  const signup = await call("sign-up/email", { email, name: "Mail test", password });
  expect(signup.ok).toBe(true);
  expect(cookies(signup)).toBe("");
  expect((await call("sign-in/email", { email, password })).status).toBe(403);
  const verify = sent.get("email-verification" + email);
  expect(Boolean(verify && /^\d{6}$/.test(verify))).toBe(true);
  expect((await call("email-otp/verify-email", { email, otp: verify })).ok).toBe(true);
  expect((await call("email-otp/verify-email", { email, otp: verify })).ok).toBe(false);
  const signIn = await call("sign-in/email", { email, password });
  expect(signIn.ok).toBe(true);
  const cookie = cookies(signIn);
  expect(Boolean(cookie)).toBe(true);
  const reset = "email-otp/request-password-reset";
  expect((await request(reset, { email }, "", "https://untrusted.invalid", mailApi)).status).toBe(
    403,
  );
  expect(sent.has("forget-password" + email)).toBe(false);
  expect((await call(reset, { email: "unknown-" + email })).ok).toBe(true);
  expect(sent.size).toBe(1);
  expect((await call(reset, { email })).ok).toBe(true);
  const otp = sent.get("forget-password" + email);
  expect(Boolean(otp)).toBe(true);
  const updated = crypto.randomUUID();
  const input = { email, otp, password: updated };
  expect((await call("email-otp/reset-password", input)).ok).toBe(true);
  expect((await call("email-otp/reset-password", input)).ok).toBe(false);
  expect((await (await call("get-session", undefined, cookie)).json()) === null).toBe(true);
  expect((await call("sign-in/email", { email, password })).ok).toBe(false);
  expect((await call("sign-in/email", { email, password: updated })).ok).toBe(true);
});

// The provider network is replaced, but redirects, signed state, database writes,
// session cookies and the desktop exchange all run through the real handler.
function socialFixture() {
  const id = crypto.randomUUID();
  const email = id + "@example.invalid";
  const providerConfig = { clientId: crypto.randomUUID(), clientSecret: crypto.randomUUID() };
  const handler = createApi(client.db, origin, secret, undefined, {
    google: providerConfig,
    github: providerConfig,
  });
  const call = (path: string, body?: object, cookie = "", from = origin) =>
    request(path, body, cookie, from, handler);
  const access = crypto.randomUUID();
  const profile = { email, verified: true };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://github.com/login/oauth/access_token")
      return Response.json({ access_token: access, token_type: "bearer" });
    if (url === "https://api.github.com/user")
      return Response.json({ id, login: "test", email: null });
    if (url === "https://api.github.com/user/emails")
      return Response.json([{ ...profile, primary: true }]);
    if (url === "https://oauth2.googleapis.com/token") {
      const payload = Buffer.from(
        JSON.stringify({
          sub: id,
          name: "Test",
          email: profile.email,
          email_verified: profile.verified,
        }),
      ).toString("base64url");
      return Response.json({
        access_token: access,
        id_token: "e30." + payload + ".test",
        token_type: "bearer",
      });
    }
    throw Error("unexpected provider request");
  });
  async function web(provider: string, cookie = "") {
    const callbackURL = origin + "/login";
    const begin = await call(
      cookie ? "link-social" : "sign-in/social",
      { provider, callbackURL, errorCallbackURL: callbackURL, disableRedirect: true },
      cookie,
    );
    expect(begin.status).toBe(200);
    const url = new URL((await begin.json()).url);
    expect(url.searchParams.get("redirect_uri")).toBe(origin + "/api/auth/callback/" + provider);
    const state = url.searchParams.get("state");
    return call(
      "callback/" + provider + "?state=" + state + "&code=" + crypto.randomUUID(),
      undefined,
      cookies(begin),
    );
  }
  async function native(provider: string, cookie = "", cancel = false) {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const started = await call(
      "desktop/start",
      { port: 51234, challenge, provider, link: !!cookie },
      cookie,
    );
    expect(started.status).toBe(200);
    const url = new URL((await started.json()).url);
    expect(url.hostname).toBe(provider === "github" ? "github.com" : "accounts.google.com");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const state = url.searchParams.get("state");
    const code = crypto.randomUUID();
    const back = await call(
      "callback/" +
        provider +
        "?state=" +
        state +
        (cancel ? "&error=access_denied" : "&code=" + code),
    );
    expect(back.status).toBe(302);
    const local = new URL(back.headers.get("location")!);
    expect(local.origin + local.pathname).toBe("http://127.0.0.1:51234/oauth/callback");
    expect(local.searchParams.get("state") === state).toBe(true);
    expect(
      local.href.includes(code) || local.href.includes(access) || back.headers.has("set-cookie"),
    ).toBe(false);
    const ticket = local.searchParams.get("ticket");
    const redeem = (v = verifier, session = cookies(started)) =>
      call("desktop/exchange", { ticket, verifier: v }, session);
    return { redeem, cancelled: local.searchParams.get("error") === "cancelled" && !ticket };
  }
  return { call, web, native, email, profile, access };
}

test("OAuth capabilities list only enabled providers and keep credentials server-only", async () => {
  const handler = createApi(client.db, origin, secret, undefined, {
    github: { clientId: crypto.randomUUID(), clientSecret: crypto.randomUUID() },
  });
  const response = await request("capabilities", undefined, "", origin, handler);
  expect(await response.json()).toEqual({ emailCodes: false, providers: ["github"] });
  const input = { provider: "github", port: 5174, challenge: "x".repeat(43), link: false };
  expect((await request("desktop/start", input)).status).toBe(400);
  expect(
    (await request("desktop/start", input, "", "https://example.invalid", handler)).status,
  ).toBe(403);
  for (const invalid of [
    { port: 80 },
    { port: 65536 },
    { challenge: "bad" },
    { provider: "other" },
    { url: "https://example.invalid" },
  ]) {
    expect(
      (await request("desktop/start", { ...input, ...invalid }, "", origin, handler)).status,
    ).toBe(400);
  }
  expect((await request("methods")).status).toBe(401);
});

test.each([
  ["desktop/start", "unavailable"],
  ["desktop/exchange", "invalid_exchange"],
  ["methods/unlink", "invalid_account"],
] as const)("POST %s checks the origin before validating its payload", async (path, error) => {
  const blocked = await request(path, {}, "", "https://example.invalid");
  expect(blocked.status).toBe(403);
  expect(await blocked.json()).toEqual({ error: "INVALID_ORIGIN" });

  const invalid = await request(path, {});
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toEqual({ error });
});

test("desktop sign-in requires the verifier and state cookie, consumes once, and revokes normally", async ({
  onTestFinished,
}) => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const { call, native, email, access } = socialFixture();
  const flow = await native("github");
  expect((await flow.redeem(randomBytes(32).toString("base64url"))).status).toBe(400);
  const results = await Promise.all([flow.redeem(), flow.redeem()]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  const signed = results.find((r) => r.ok)!;
  expect(signed.headers.getSetCookie()).toHaveLength(1);
  const cookie = cookies(signed);
  const body = await signed.json();
  expect(Object.keys(body)).toEqual(["user"]);
  expect(body.user.email === email && !!cookie && !cookie.includes(access)).toBe(true);
  expect(
    (await (await call("get-session", undefined, cookie)).json()).user.id === body.user.id,
  ).toBe(true);
  const rows = await client.db
    .select()
    .from(schema.account)
    .where(eq(schema.account.userId, body.user.id));
  expect(
    rows.length === 1 && rows.every((r) => !r.accessToken && !r.refreshToken && !r.idToken),
  ).toBe(true);
  expect((await call("sign-out", {}, cookie)).ok).toBe(true);
  expect((await call("methods", undefined, cookie)).status).toBe(401);
  expect((await (await native("google")).redeem(undefined, "")).ok).toBe(false);
  expect((await native("google", "", true)).cancelled).toBe(true);
});

test("web and desktop linking require a fresh session even while the account remains signed in", async ({
  onTestFinished,
}) => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const { call, email } = socialFixture();
  const signup = await call("sign-up/email", {
    email,
    name: "Example",
    password: crypto.randomUUID(),
  });
  const cookie = cookies(signup);
  const owner = (await signup.json()).user.id;
  await client.db
    .update(schema.session)
    .set({ createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000) })
    .where(eq(schema.session.userId, owner));
  expect((await call("methods", undefined, cookie)).status).toBe(200);
  const web = await call(
    "link-social",
    { provider: "github", callbackURL: origin + "/login" },
    cookie,
  );
  expect(web.status).toBe(403);
  const desktop = await call(
    "desktop/start",
    {
      provider: "github",
      port: 51234,
      challenge: randomBytes(32).toString("base64url"),
      link: true,
    },
    cookie,
  );
  expect(desktop.status).toBe(403);
  expect(await desktop.json()).toEqual({ error: "reauthenticate" });
  expect((await (await call("methods", undefined, cookie)).json()).accounts).toEqual([]);
});

test("web email collisions require explicit linking and desktop link keeps the original account", async ({
  onTestFinished,
}) => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const { call, web, native, email, profile } = socialFixture();
  const signup = await call("sign-up/email", {
    email,
    name: "Example",
    password: crypto.randomUUID(),
  });
  const existing = cookies(signup);
  const owner = (await signup.json()).user.id;
  const collision = await web("github");
  expect(new URL(collision.headers.get("location")!).searchParams.get("error")).toBe(
    "account_not_linked",
  );
  profile.email = "other-" + email;
  expect((await (await native("github", existing)).redeem()).ok).toBe(false);
  profile.email = email;
  const linked = await (await native("github", existing)).redeem();
  expect(linked.status).toBe(200);
  expect(linked.headers.has("set-cookie")).toBe(false);
  const methods = await (await call("methods", undefined, existing)).json();
  expect(methods.password).toBe(true);
  expect(methods.accounts.map((a: { provider: string }) => a.provider)).toEqual(["github"]);
  const back = await web("github");
  const session = await (await call("get-session", undefined, cookies(back))).json();
  expect(session.user.id === owner).toBe(true);
  const id = methods.accounts[0].id;
  expect((await call("methods/unlink", { id }, existing, "https://example.invalid")).status).toBe(
    403,
  );
  expect((await call("methods/unlink", { id }, existing)).ok).toBe(true);
});

test("Google and GitHub verify email and simultaneous unlinks leave a usable login", async ({
  onTestFinished,
}) => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const { web, call, profile } = socialFixture();
  profile.verified = false;
  const denied = await web("github");
  expect(new URL(denied.headers.get("location")!).searchParams.has("error")).toBe(true);
  profile.verified = true;
  const first = await web("google");
  const cookie = cookies(first);
  expect(first.headers.get("location") === origin + "/login").toBe(true);
  expect((await web("github", cookie)).headers.get("location") === origin + "/login").toBe(true);
  const methods = async () =>
    (await (await call("methods", undefined, cookie)).json()).accounts as { id: string }[];
  const accounts = await methods();
  expect(accounts.length).toBe(2);
  expect((await call("unlink-account", { accountId: accounts[0]!.id }, cookie)).ok).toBe(false);
  const results = await Promise.all(
    accounts.map(({ id }) => call("methods/unlink", { id }, cookie)),
  );
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  expect((await methods()).length).toBe(1);
});

test("a revoked initiating session cannot complete an in-flight provider link", async ({
  onTestFinished,
}) => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const { call, native, email } = socialFixture();
  const password = crypto.randomUUID();
  const response = await call("sign-up/email", { email, password, name: "Example" });
  const original = cookies(response);
  const pending = await native("google", original);
  expect((await call("sign-out", {}, original)).ok).toBe(true);
  expect((await pending.redeem()).ok).toBe(false);
  const fresh = cookies(await call("sign-in/email", { email, password }));
  const methods = await (await call("methods", undefined, fresh)).json();
  expect(methods.accounts).toHaveLength(0);
});

test("a desktop ticket expires independently of the provider session", async ({
  onTestFinished,
}) => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const { native } = socialFixture();
  const pending = await native("google");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 61_000);
  const response = await pending.redeem();
  expect(response.status).toBe(400);
  expect((await response.json()).error).toBe("expired");
  expect(response.headers.has("set-cookie")).toBe(false);
});

test("failed email delivery keeps the acknowledgement and logs only a safe diagnostic", async ({
  onTestFinished,
}) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => {
    log.mockRestore();
  });
  const handler = createApi(client.db, origin, secret, async (email, otp) => {
    throw Error(email + otp);
  });
  const response = await request(
    "sign-up/email",
    {
      name: "Delivery test",
      email: crypto.randomUUID() + "@example.invalid",
      password: crypto.randomUUID(),
    },
    "",
    origin,
    handler,
  );
  expect(response.ok).toBe(true);
  expect(cookies(response)).toBe("");
  expect(log.mock.calls).toEqual([["Account email delivery failed", { reason: "unknown" }]]);
});

test("OAuth-only users can set an initial password on a fresh session, change password, and update display name", async ({
  onTestFinished,
}) => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const { web, call, email } = socialFixture();
  const oauth = await web("github");
  const cookie = cookies(oauth);

  // Starts without a password credential.
  const initialMethods = await (await call("methods", undefined, cookie)).json();
  expect(initialMethods.password).toBe(false);
  expect(initialMethods.accounts).toHaveLength(1);

  // Origin check and validation apply to /methods/password.
  expect(
    (
      await call(
        "methods/password",
        { newPassword: "valid-password-1" },
        cookie,
        "https://evil.invalid",
      )
    ).status,
  ).toBe(403);
  expect((await call("methods/password", { newPassword: "short" }, cookie)).status).toBe(400);

  // Setting initial password succeeds on a fresh session and cannot be called twice.
  const firstPassword = "Initial-Password-123!";
  const setRes = await call("methods/password", { newPassword: firstPassword }, cookie);
  expect(setRes.status).toBe(200);
  expect(await setRes.json()).toEqual({ status: true });
  expect(
    (await call("methods/password", { newPassword: "Another-Password-123!" }, cookie)).status,
  ).toBe(409);

  // Now that password is set, unlinking the sole OAuth provider is allowed.
  const afterSet = await (await call("methods", undefined, cookie)).json();
  expect(afterSet.password).toBe(true);
  expect((await call("methods/unlink", { id: afterSet.accounts[0].id }, cookie)).ok).toBe(true);

  // Sign in on a second device with the new password, then change password revoking other sessions.
  const device2 = cookies(await call("sign-in/email", { email, password: firstPassword }));
  expect(device2).toBeTruthy();
  const wrongCurrent = await call(
    "change-password",
    {
      currentPassword: "wrong-password",
      newPassword: "Updated-Password-456!",
      revokeOtherSessions: true,
    },
    cookie,
  );
  expect(wrongCurrent.ok).toBe(false);

  const secondPassword = "Updated-Password-456!";
  const changed = await call(
    "change-password",
    { currentPassword: firstPassword, newPassword: secondPassword, revokeOtherSessions: true },
    cookie,
  );
  expect(changed.ok).toBe(true);
  const rotatedCookie = cookies(changed) || cookie;

  // Other device session was revoked.
  expect(await (await call("get-session", undefined, device2)).json()).toBeNull();

  // Update display name and verify persistence.
  const updated = await call("update-user", { name: "Kipivo Reviewer" }, rotatedCookie);
  expect(updated.ok).toBe(true);
  const session = await (await call("get-session", undefined, rotatedCookie)).json();
  expect(session.user.name).toBe("Kipivo Reviewer");

  // Delete account enforces origin, email confirmation, and password verification.
  expect(
    (
      await call(
        "methods/delete-account",
        { confirmEmail: email, password: secondPassword },
        rotatedCookie,
        "https://evil.invalid",
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await call(
        "methods/delete-account",
        { confirmEmail: "wrong@example.invalid", password: secondPassword },
        rotatedCookie,
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await call(
        "methods/delete-account",
        { confirmEmail: email, password: "wrong-password" },
        rotatedCookie,
      )
    ).status,
  ).toBe(401);

  const deleted = await call(
    "methods/delete-account",
    { confirmEmail: email, password: secondPassword },
    rotatedCookie,
  );
  expect(deleted.status).toBe(200);
  expect(await deleted.json()).toEqual({ deleted: true });
  expect(deleted.headers.get("set-cookie")).toContain("Max-Age=0");
  expect(await (await call("get-session", undefined, rotatedCookie)).json()).toBeNull();
  expect((await call("sign-in/email", { email, password: secondPassword })).ok).toBe(false);
});
