import assert from "node:assert/strict";
import test from "node:test";
import {
  createPostgresDb,
  migratePostgresDb,
  session,
  verification,
  CLOUD_MIGRATIONS_DIR,
} from "@kipivo/db";
import { createTestPg } from "@voidmix/drizzle/testing/pg";
import { eq, like } from "drizzle-orm";
import { createCloudApiApp } from "./app.js";

test("OAuth state is consumed once across two API instances, after cookie validation", async (t) => {
  const url = process.env.KIPIVO_TEST_POSTGRES_URL;
  const db = url
    ? createPostgresDb(url)
    : await createTestPg({ migrationsFolder: CLOUD_MIGRATIONS_DIR });
  const peer = url ? createPostgresDb(url) : db;
  t.after(async () => {
    if (peer !== db) await peer.close();
    await db.close();
  });
  if (url) await migratePostgresDb(db.db);
  const base = "http://cloud.local";
  const options = {
    oauthConfigs: { github: { clientId: "client", clientSecret: "secret" } },
    authBaseUrl: base,
  };
  const a = createCloudApiApp({ ...options, db: db.db });
  const b = createCloudApiApp({ ...options, db: peer.db });
  let exchanges = 0;
  let verified = true;
  let email = "oauth-" + crypto.randomUUID() + "@example.com";
  let identity = 1;
  t.mock.method(globalThis, "fetch", async (input: Request | string | URL) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    if (target.pathname === "/login/oauth/access_token") {
      exchanges++;
      return Response.json({ access_token: "dummy", token_type: "bearer", scope: "user:email" });
    }
    if (target.pathname === "/user")
      return Response.json({ id: identity, login: "member", name: "Member", email });
    if (target.pathname === "/user/emails")
      return Response.json([{ email, primary: true, verified }]);
    throw new Error("Unexpected provider call");
  });
  async function begin(expired = false) {
    const res = await a.request(base + "/api/auth/oauth/github/start?format=json");
    assert.equal(res.status, 200);
    const { state } = (await res.json()) as { state: string };
    const cookie = res.headers
      .getSetCookie()
      .map((h) => h.split(";")[0])
      .join("; ");
    if (expired)
      await db.db
        .update(verification)
        .set({ expiresAt: new Date(0) })
        .where(eq(verification.identifier, "auth-state:" + state));
    return (app: typeof a, valid = true) =>
      app.request(base + "/api/auth/callback/github?code=stub&state=" + encodeURIComponent(state), {
        headers: { cookie: valid ? cookie : "" },
      });
  }
  const callback = await begin();
  await callback(b, false);
  assert.equal(exchanges, 0);
  const results = await Promise.all([callback(a), callback(b)]);
  assert.equal(exchanges, 1);
  const succeeded = (r: Response) => r.headers.get("location") === base + "/devices";
  assert.equal(results.filter(succeeded).length, 1);
  assert.equal((await db.db.select().from(session)).length, 1);
  assert.equal(
    (await db.db.select().from(verification).where(like(verification.identifier, "oauth-used:%")))
      .length,
    1,
  );
  await callback(b);
  assert.equal(exchanges, 1);
  const expired = await begin(true);
  await expired(a);
  assert.equal(exchanges, 1);
  identity++;
  const other = await begin();
  assert.equal(succeeded(await other(b)), false);
  identity++;
  email = "unverified-" + crypto.randomUUID() + "@example.com";
  verified = false;
  const unverified = await begin();
  assert.equal(succeeded(await unverified(a)), false);
  assert.equal((await db.db.select().from(session)).length, 1);
});
