import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq, like, sql } from "drizzle-orm";
import { verification } from "@kipivo/db/schema/auth";
import { harness, login, rpc, testOrigin } from "./harness";

let app: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  app = await harness();
});
afterAll(async () => {
  await app?.close();
});

const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
const desktopOrigin = "tauri://localhost";

async function requestCode(cookie: string, origin = testOrigin, client = "desktop") {
  const verifier = random();
  const state = random();
  const challenge = Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  ).toString("base64url");
  const response = await fetch(new URL(`/api/${client}/authorize`, app.url), {
    method: "POST",
    headers: { Cookie: cookie, Origin: origin },
    body: new URLSearchParams({ code_challenge: challenge, state }),
    redirect: "manual",
  });
  return { response, verifier, state };
}

function exchange(code: string, verifier: string, client = "desktop") {
  return fetch(new URL(`/api/${client}/exchange`, app.url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier }),
  });
}

test("desktop code requires browser consent, matches PKCE and can only be claimed once", async () => {
  const { cookie, workspace } = await login(app.url);
  expect((await requestCode("not-a-session")).response.status).toBe(401);
  expect((await requestCode(cookie, "https://invalid.example")).response.status).toBe(403);
  const { response, verifier, state } = await requestCode(cookie);
  expect(response.status).toBe(303);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const destination = new URL(response.headers.get("Location")!);
  expect(`${destination.protocol}//${destination.host}${destination.pathname}`).toBe(
    "kipivo://auth/callback",
  );
  expect(destination.searchParams.get("state")).toBe(state);
  const code = destination.searchParams.get("code")!;
  expect(code).toHaveLength(43);
  expect((await exchange(code, random())).status).toBe(400);
  const claims = await Promise.all([exchange(code, verifier), exchange(code, verifier)]);
  expect(claims.map((claim) => claim.status).sort()).toEqual([200, 400]);
  const claimed = claims.find((claim) => claim.ok)!;
  expect(claimed.headers.get("Set-Cookie")).toBeNull();
  expect(claimed.headers.get("Cache-Control")).toBe("no-store");
  const { session_token } = await claimed.json();
  const headers = { Authorization: `Bearer ${session_token}`, Origin: desktopOrigin };
  expect(await rpc(app.url, headers).workspaces.list({})).toContainEqual(workspace);
  const stream = await fetch(new URL(`/sse?topic=workspace:${workspace.id}`, app.url), { headers });
  expect(stream.status).toBe(200);
  expect(stream.headers.get("Access-Control-Allow-Origin")).toBe(desktopOrigin);
  await stream.body?.cancel();
});

test("expired desktop grants and cross-origin cookie authentication are rejected", async () => {
  const { cookie } = await login(app.url);
  const { response, verifier } = await requestCode(cookie);
  const code = new URL(response.headers.get("Location")!).searchParams.get("code")!;
  const grants = await app.db
    .select()
    .from(verification)
    .where(like(verification.identifier, "kipivo:desktop:%"));
  expect(grants).toHaveLength(1);
  expect(grants[0]!.expiresAt.getTime() - grants[0]!.createdAt.getTime()).toBe(60_000);
  expect(grants[0]!.identifier).not.toContain(code);
  await app.db
    .update(verification)
    .set({ expiresAt: sql`now() - interval '1 second'` })
    .where(eq(verification.id, grants[0]!.id));
  expect((await exchange(code, verifier)).status).toBe(400);

  const endpoint = new URL("/rpc/workspaces/list", app.url);
  const preflight = (origin: string) =>
    fetch(endpoint, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization, content-type",
      },
    });
  for (const origin of [
    desktopOrigin,
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://127.0.0.1:1420",
  ]) {
    const response = await preflight(origin);
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull();
  }
  expect((await preflight("https://invalid.example")).status).toBe(403);
  const cookieOnly = await fetch(endpoint, {
    method: "POST",
    headers: { Origin: desktopOrigin, Cookie: cookie, "Content-Type": "application/json" },
    body: '{"json":{}}',
  });
  expect(cookieOnly.status).toBe(401);
});

test("mobile authorizes a bearer session and grants are isolated by client and consumed atomically", async () => {
  const { cookie, workspace } = await login(app.url);
  expect((await requestCode("not-a-session", testOrigin, "mobile")).response.status).toBe(401);
  expect((await requestCode(cookie, "https://invalid.example", "mobile")).response.status).toBe(
    403,
  );
  const mobile = await requestCode(cookie, testOrigin, "mobile");
  const desktop = await requestCode(cookie);
  expect(mobile.response.status).toBe(303);
  expect(mobile.response.headers.get("Cache-Control")).toBe("no-store");
  const destination = new URL(mobile.response.headers.get("Location")!);
  expect(`${destination.protocol}//${destination.host}${destination.pathname}`).toBe(
    "kipivo-mobile://auth/callback",
  );
  expect([...destination.searchParams.keys()].sort()).toEqual(["code", "state"]);
  expect(destination.searchParams.get("state")).toBe(mobile.state);
  const code = destination.searchParams.get("code")!;
  const desktopCode = new URL(desktop.response.headers.get("Location")!).searchParams.get("code")!;
  expect((await exchange(desktopCode, desktop.verifier, "mobile")).status).toBe(400);
  expect((await exchange(code, mobile.verifier)).status).toBe(400);
  expect((await exchange(code, random(), "mobile")).status).toBe(400);
  const grants = await app.db
    .select()
    .from(verification)
    .where(like(verification.identifier, "kipivo:mobile:%"));
  expect(grants).toHaveLength(1);
  expect(grants[0]!.identifier).not.toContain(code);
  expect(grants[0]!.value.endsWith(":mobile")).toBe(true);
  expect(grants[0]!.expiresAt.getTime() - grants[0]!.createdAt.getTime()).toBe(60_000);

  const claims = await Promise.all([
    exchange(code, mobile.verifier, "mobile"),
    exchange(code, mobile.verifier, "mobile"),
  ]);
  expect(claims.map((claim) => claim.status).sort()).toEqual([200, 400]);
  const claimed = claims.find((claim) => claim.ok)!;
  expect(claimed.headers.get("Set-Cookie")).toBeNull();
  const { session_token, token_type } = await claimed.json();
  expect(token_type).toBe("Bearer");
  const headers = { Authorization: `Bearer ${session_token}` };
  const session = await fetch(new URL("/api/auth/get-session", app.url), { headers });
  expect(await session.json()).toMatchObject({ user: { id: expect.any(String) } });
  expect(await rpc(app.url, headers).workspaces.list({})).toContainEqual(workspace);
  expect((await exchange(desktopCode, desktop.verifier)).status).toBe(200);
});

test("mobile rejects an expired grant and Desktop accepts a pre-upgrade grant", async () => {
  const { cookie } = await login(app.url);
  const mobile = await requestCode(cookie, testOrigin, "mobile");
  const code = new URL(mobile.response.headers.get("Location")!).searchParams.get("code")!;
  await app.db
    .update(verification)
    .set({ expiresAt: sql`now() - interval '1 second'` })
    .where(like(verification.identifier, "kipivo:mobile:%"));
  expect((await exchange(code, mobile.verifier, "mobile")).status).toBe(400);

  const desktop = await requestCode(cookie);
  const desktopCode = new URL(desktop.response.headers.get("Location")!).searchParams.get("code")!;
  await app.db
    .update(verification)
    .set({ value: sql`regexp_replace(${verification.value}, ':desktop$', '')` })
    .where(like(verification.identifier, "kipivo:desktop:%"));
  expect((await exchange(desktopCode, desktop.verifier)).status).toBe(200);
});
