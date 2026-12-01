import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  accountFileDeletions,
  files,
  pushTokens,
  runnerTokens,
  session,
  user,
} from "@kipivo/db/schema";
import { purgeAccountFiles } from "../src/storage/maintenance";
import { FixtureRunner, harness, post, rpc, waitFor } from "./harness";

const email = "m16@example.test";
const password = "account-fixture-original";
const nextPassword = "account-fixture-updated";
const oldLogin = (url: URL, value = password) =>
  post(url, "/api/auth/sign-in/email", { email, password: value });
const signup = (url: URL) =>
  post(url, "/api/auth/sign-up/email", { name: "Account", email, password });
const cookie = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
const getSession = async (url: URL, value: string) =>
  (await fetch(new URL("/api/auth/get-session", url), { headers: { cookie: value } })).json();

async function signIn(url: URL) {
  const response = await oldLogin(url);
  expect(response.status).toBe(200);
  return cookie(response);
}

test("auth, authenticated writes and uploads throttle across control planes", async () => {
  const app = await harness({
    rateLimits: { windowMs: 350, auth: 1, files: 1, rpc: 1 },
    storage: {
      adapter: { put: async () => {}, delete: async () => {}, stream: () => new ReadableStream() },
    },
  });
  try {
    const peer = await app.startPeer();
    const registered = await signup(app.url);
    expect(registered.status).toBe(200);
    expect(registered.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(registered.headers.get("Referrer-Policy")).toBe("no-referrer");
    const blocked = await oldLogin(peer.url);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("1");
    expect(await blocked.json()).toEqual({ error: "TOO_MANY_REQUESTS" });
    const headers = { cookie: cookie(registered) };
    const client = rpc(app.url, headers);
    const [space] = await client.workspaces.list({});
    const upload = (url: URL) =>
      fetch(new URL(`/api/files/${space!.id}`, url), {
        method: "POST",
        headers: { ...headers, "X-Kipivo-Filename": "notes.txt", "content-type": "text/plain" },
        body: "hello",
      });
    expect((await upload(app.url)).status).toBe(201);
    expect((await upload(peer.url)).status).toBe(429);
    await client.account.revokeOtherSessions({});
    const second = await post(peer.url, "/rpc/account/revokeOtherSessions", { json: {} }, headers);
    expect(second.status).toBe(429);
    expect(await second.json()).toEqual({ error: "TOO_MANY_REQUESTS" });
    expect(await rpc(peer.url, headers).account.listSessions({})).toHaveLength(1);
    await Bun.sleep(370);
    expect((await oldLogin(app.url)).status).toBe(200);
    await rpc(peer.url, headers).account.revokeOtherSessions({});
  } finally {
    await app.close();
  }
});

test("lists only owned session metadata and revokes sessions across replicas with a cap of ten", async () => {
  const app = await harness();
  try {
    const peer = await app.startPeer();
    const registration = await signup(app.url);
    const oldest = cookie(registration);
    const all = [oldest];
    for (let index = 0; index < 10; index++)
      all.push(await signIn(index % 2 === 0 ? app.url : peer.url));
    expect(await getSession(peer.url, oldest)).toBeNull();
    const current = all.at(-1)!;
    const client = rpc(app.url, { cookie: current });
    const rows = await client.account.listSessions({});
    expect(rows).toHaveLength(10);
    const nativeList = await fetch(new URL("/api/auth/list-sessions", app.url), {
      headers: { cookie: current },
    });
    expect(nativeList.status).toBe(404);
    expect(rows.filter((row) => row.current)).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual(
      ["createdAt", "current", "expiresAt", "id", "ipAddress", "userAgent"].sort(),
    );
    const { session: other } = await getSession(peer.url, all.at(-2)!);
    const stranger = await post(app.url, "/api/auth/sign-up/email", {
      email: "other@example.test",
      password,
      name: "Other",
    });
    await expect(
      rpc(app.url, { cookie: cookie(stranger) }).account.revokeSession({ sessionId: other.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await client.account.revokeSession({ sessionId: other.id });
    expect(await getSession(peer.url, all.at(-2)!)).toBeNull();
    await client.account.revokeOtherSessions({});
    expect(await getSession(peer.url, all.at(-3)!)).toBeNull();
    expect(await client.account.listSessions({})).toHaveLength(1);
  } finally {
    await app.close();
  }
});

test("changes a password and deletes account data, tokens and owned file objects", async () => {
  const objects = new Set<string>();
  const app = await harness({
    storage: {
      adapter: {
        put: async (key) => {
          objects.add(key);
        },
        delete: async () => {
          throw new Error("Storage is temporarily unavailable");
        },
        stream: () => new ReadableStream(),
      },
    },
  });
  try {
    const response = await signup(app.url);
    const sessionCookie = cookie(response);
    const { user: owner } = await response.json();
    const other = await signIn(app.url);
    const client = rpc(app.url, { cookie: sessionCookie });
    await expect(
      client.account.changePassword({ currentPassword: "wrong", newPassword: nextPassword }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.account.changePassword({ currentPassword: password, newPassword: "short" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await client.account.changePassword({
      currentPassword: password,
      newPassword: nextPassword,
      revokeOtherSessions: true,
    });
    expect(await getSession(app.url, other)).toBeNull();
    expect((await oldLogin(app.url)).status).toBe(401);
    expect((await oldLogin(app.url, nextPassword)).status).toBe(200);
    const [space] = await client.workspaces.list({});
    const runner = await client.runners.register({ name: "test-runner", workspaceId: space!.id });
    await client.pushTokens.register({
      platform: "android",
      locale: "en",
      token: "ExponentPushToken[account-test-token]",
    });
    const remote = new FixtureRunner(app.url, { authorization: `Bearer ${runner.runnerToken}` });
    await remote.hello();
    const closed = new Promise<CloseEvent>((resolve) =>
      remote.socket.addEventListener("close", resolve, { once: true }),
    );
    const upload = await fetch(new URL(`/api/files/${space!.id}`, app.url), {
      method: "POST",
      headers: {
        cookie: sessionCookie,
        "x-kipivo-filename": "account.txt",
        "content-type": "text/plain",
      },
      body: "account data",
    });
    expect(upload.status).toBe(201);
    const artifact = await upload.json();
    expect(objects.has(artifact.id)).toBe(true);
    await expect(client.account.delete({ confirm: "DELETE", password })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await client.account.delete({ confirm: "DELETE", password: nextPassword });
    expect((await closed).code).toBe(1008);
    expect(await getSession(app.url, sessionCookie)).toBeNull();
    expect(await app.db.select().from(user).where(eq(user.id, owner.id))).toHaveLength(0);
    expect(await app.db.select().from(session).where(eq(session.userId, owner.id))).toHaveLength(0);
    expect(
      await app.db.select().from(pushTokens).where(eq(pushTokens.userId, owner.id)),
    ).toHaveLength(0);
    expect(
      await app.db.select().from(runnerTokens).where(eq(runnerTokens.runnerId, runner.runnerId)),
    ).toHaveLength(0);
    expect(await app.db.select().from(files).where(eq(files.uploaderId, owner.id))).toHaveLength(0);
    expect(await app.db.select().from(accountFileDeletions)).toHaveLength(1);
    await purgeAccountFiles(
      app.db,
      {
        put: async () => {},
        delete: async (key) => {
          objects.delete(key);
        },
        stream: () => new ReadableStream(),
      },
      new Date(Date.now() + 360_000),
    );
    expect(objects.size).toBe(0);
    expect(await app.db.select().from(accountFileDeletions)).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test("delivers a one-time reset link through the injected adapter and revokes old sessions", async () => {
  const sent: { to: string; url: string }[] = [];
  const app = await harness({
    email: {
      sendPasswordReset(message) {
        sent.push(message);
        return Promise.resolve();
      },
    },
  });
  try {
    const registered = await signup(app.url);
    const providers = await fetch(new URL("/api/auth/providers", app.url));
    expect(await providers.json()).toMatchObject({ passwordReset: true });
    const request = await post(app.url, "/api/auth/request-password-reset", { email });
    expect(request.status).toBe(200);
    const message = await waitFor(() => sent[0], Boolean, "reset email");
    expect(message!.to).toBe(email);
    const resetUrl = new URL(message!.url);
    expect(resetUrl.origin).toBe("http://localhost:3000");
    expect(resetUrl.pathname).toBe("/reset-password");
    const body = { token: resetUrl.searchParams.get("token"), newPassword: nextPassword };
    expect((await post(app.url, "/api/auth/reset-password", body)).status).toBe(200);
    expect((await post(app.url, "/api/auth/reset-password", body)).status).toBe(400);
    expect(await getSession(app.url, cookie(registered))).toBeNull();
    expect((await oldLogin(app.url, nextPassword)).status).toBe(200);
  } finally {
    await app.close();
  }
});
