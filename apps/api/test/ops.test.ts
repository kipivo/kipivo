import { alertDelivery } from "../src/telemetry/maintenance";
import { expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { configureEntitlements } from "../src/billing/entitlements";
import {
  creditBuckets,
  notifications,
  opsAuditLogs,
  runnerTokens,
  runners,
  session,
  usageLedger,
  user,
  userPreferences,
  workspaceMembers,
  workspaces,
} from "@kipivo/db/schema";
import { createThresholdPush } from "../src/push";
import { createTelemetry } from "../src/telemetry/transport";
import { checkUsageBudgets } from "../src/usage/budget";
import { csvCell } from "../src/usage/summary";
import { FixtureRunner, harness, login, post, rpc, waitFor } from "./harness";

const adminEmail = "ops@example.test";
type App = Awaited<ReturnType<typeof harness>>;
type Actor = Awaited<ReturnType<typeof login>>;
const quota = {
  maxBots: 9,
  maxConcurrentRuns: 8,
  monthlyMicrocents: 0,
  maxFileBytes: 200_000,
  sandboxMinutes: 0,
  retentionDays: 30,
};
const URLfor = (app: App, route: string) => new URL("/api/ops/" + route, app.url);
const call = (app: App, actor: Actor, route: string) =>
  fetch(URLfor(app, route), { headers: { Cookie: actor.cookie } });

async function uid(app: App, actor: Actor) {
  const [space] = await app.db
    .select({ userId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, actor.workspace.id));
  if (!space) throw new Error("Could not identify fixture");
  return space.userId;
}

async function getAdmin(app: App) {
  const actor = await login(app.url);
  await app.db
    .update(user)
    .set({ email: adminEmail, emailVerified: true })
    .where(eq(user.id, await uid(app, actor)));
  return actor;
}

function action(app: App, admin: Actor, body: object) {
  return post(app.url, "/api/ops/actions", body, { Cookie: admin.cookie });
}

test("ops requires a verified allowlisted account and applies complete cross-space freeze isolation", async () => {
  const app = await harness({
    ops: { emails: [adminEmail], singleCreditCap: 100, monthlyCreditCap: 150 },
  });
  try {
    const [admin, target, colleague] = await Promise.all([
      getAdmin(app),
      login(app.url),
      login(app.url),
    ]);
    const userId = await uid(app, target);
    const otherId = await uid(app, colleague);
    for (const route of ["access", "overview", "audit", "accounts?search=" + userId]) {
      expect((await call(app, target, route)).status).toBe(403);
      expect((await fetch(URLfor(app, route))).status).toBe(403);
    }
    expect((await call(app, admin, "access")).status).toBe(200);
    const team = await colleague.client.workspaces.create({ name: "Ops test" });
    const memberSpace = await colleague.client.workspaces.create({ name: "Member test" });
    const formerSpace = await colleague.client.workspaces.create({ name: "Former team" });
    await app.db.insert(workspaceMembers).values([
      { workspaceId: team.id, userId, role: "maintainer" },
      { workspaceId: memberSpace.id, userId, role: "member" },
      { workspaceId: formerSpace.id, userId, role: "maintainer" },
    ]);
    const enroll = (actor: Actor, workspaceId: string, name: string) =>
      actor.client.runners.register({ workspaceId, name });
    const personal = await enroll(target, target.workspace.id, "Personal");
    const known = await enroll(target, formerSpace.id, "Registered");
    const oldTeam = await enroll(colleague, team.id, "Legacy");
    const oldMember = await enroll(colleague, memberSpace.id, "Member legacy");
    const knownOther = await enroll(colleague, team.id, "Colleague");
    const sandbox = await enroll(colleague, team.id, "Shared Sandbox");
    await app.db
      .update(runners)
      .set({ registeredByUserId: null })
      .where(eq(runners.id, oldTeam.runnerId));
    await app.db
      .update(runners)
      .set({ registeredByUserId: null })
      .where(eq(runners.id, oldMember.runnerId));
    await app.db
      .update(runners)
      .set({ registeredByUserId: null, kind: "sandbox" })
      .where(eq(runners.id, sandbox.runnerId));
    await app.db
      .delete(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, formerSpace.id), eq(workspaceMembers.userId, userId)),
      );
    const [registration] = await app.db
      .select()
      .from(runners)
      .where(eq(runners.id, known.runnerId));
    expect(registration?.registeredByUserId).toBe(userId);
    const [other] = await app.db.select().from(runners).where(eq(runners.id, knownOther.runnerId));
    expect(other?.registeredByUserId).toBe(otherId);

    const peer = await app.startPeer();
    const connected = new FixtureRunner(peer.url, {
      authorization: "Bearer " + oldTeam.runnerToken,
    });
    await connected.hello();
    const disconnected = Promise.withResolvers<void>();
    connected.socket.addEventListener("close", () => disconnected.resolve(), { once: true });
    const route = "/ws/runner";
    const handshake = (token: string) =>
      fetch(new URL(route, app.url), { headers: { Authorization: "Bearer " + token } });
    expect(
      (await action(app, admin, { action: "freeze", targetId: userId, reason: " " })).status,
    ).toBe(400);
    expect(
      (
        await action(app, admin, {
          action: "freeze",
          targetId: userId,
          reason: "Credential incident",
        })
      ).status,
    ).toBe(200);
    await disconnected.promise;
    expect(await app.db.select().from(session).where(eq(session.userId, userId))).toHaveLength(0);
    await expect(target.client.workspaces.list({})).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      rpc(app.url, { Authorization: "Bearer " + target.signedToken }).workspaces.list({}),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const runner of [personal, known, oldTeam])
      expect((await handshake(runner.runnerToken)).status).toBe(403);
    for (const runner of [oldMember, knownOther, sandbox])
      expect((await handshake(runner.runnerToken)).status).toBe(426);
    const [audit] = await app.db.select().from(opsAuditLogs);
    expect(audit?.metadata.runnerIds).toEqual(
      [personal.runnerId, known.runnerId, oldTeam.runnerId].sort(),
    );
    expect(audit?.actorEmail).toBe(adminEmail);
    expect(audit?.reason).toBe("Credential incident");
    await expect(
      (async () => {
        await app.db.delete(opsAuditLogs);
      })(),
    ).rejects.toThrow();
    expect(
      (await action(app, admin, { action: "unfreeze", targetId: userId, reason: "Recovered" }))
        .status,
    ).toBe(200);
    expect((await handshake(oldTeam.runnerToken)).status).toBe(403);
    const [revoked] = await app.db
      .select()
      .from(runnerTokens)
      .where(eq(runnerTokens.runnerId, oldTeam.runnerId));
    expect(revoked?.revokedAt).toBeInstanceOf(Date);

    await configureEntitlements(app.db, { free: quota, pro: quota, team: quota });
    const change = (microcents: number) =>
      action(app, admin, {
        action: "grant_credits",
        targetId: team.id,
        reason: "Service recovery",
        microcents,
      });
    expect((await change(101)).status).toBe(409);
    expect((await change(100)).status).toBe(200);
    expect((await change(51)).status).toBe(409);
    expect(await app.db.select().from(creditBuckets)).toHaveLength(1);

    for (const route of ["overview", "accounts?search=" + userId, "audit"]) {
      const response = await call(app, admin, route);
      expect(response.status).toBe(200);
      const content = await response.text();
      expect(content).not.toContain("tokenHash");
      expect(content).not.toContain("runnerToken");
      expect(content).not.toContain("content");
    }
  } finally {
    await app.close();
  }
});

test("usage CSV escapes spreadsheet formulas and budget notifications deduplicate 80% and 100%", async () => {
  expect(csvCell('\t=HYPERLINK("x")')).toBe('"\'\t=HYPERLINK(""x"")"');
  const app = await harness();
  try {
    const owner = await login(app.url);
    const userId = await uid(app, owner);
    const other = await login(app.url);
    await app.db.insert(userPreferences).values({ userId, dailySpendLimitCents: 100 });
    await app.db.insert(usageLedger).values({
      userId,
      workspaceId: owner.workspace.id,
      provider: "mock",
      model: "=never-evaluate",
      inputTokens: 33,
      outputTokens: 12,
      estimatedMicrocents: 85_000_000,
      settledAt: new Date(),
    });
    const push = createThresholdPush(app.db, {
      fetch: async () => {
        throw new Error("No test device should be registered");
      },
    });
    await checkUsageBudgets(app.db, push);
    await checkUsageBudgets(app.db, push);
    expect(await app.db.select().from(notifications)).toHaveLength(1);
    await app.db.update(usageLedger).set({ estimatedMicrocents: 100_000_000 });
    await checkUsageBudgets(app.db, push);
    await checkUsageBudgets(app.db, push);
    expect(await app.db.select().from(notifications)).toHaveLength(2);
    const usage = await owner.client.usage.summary({
      workspaceId: owner.workspace.id,
      period: "week",
      dimension: "model",
    });
    expect(usage.totals.input).toBe(33);
    const path = new URL(`/api/workspaces/${owner.workspace.id}/usage.csv?period=month`, app.url);
    expect(await (await fetch(path, { headers: { Cookie: owner.cookie } })).text()).toContain(
      '"\'=never-evaluate"',
    );
    expect((await fetch(path, { headers: { Cookie: other.cookie } })).status).toBe(404);
  } finally {
    await app.close();
  }
});

test("only configured telemetry delivers sanitized aggregates and diagnostics to mock HTTP", async () => {
  const calls: { url: string; body: string }[] = [];
  const request = (async (url: URL, options: RequestInit) => {
    calls.push({ url: url.href, body: String(options.body) });
    return Response.json({});
  }) as unknown as typeof fetch;
  const record = {
    event: "http_request",
    level: "error",
    route: "/rpc/*",
    status: 500,
    duration_ms: 8,
    authorization: "Bearer concealed",
    workspace_id: "private-space",
    prompt: "private-user-body",
  };
  const off = createTelemetry({ fetch: request });
  off.record(record);
  await off.alert("test");
  expect(calls).toHaveLength(0);
  const on = createTelemetry({
    fetch: request,
    posthog: { apiKey: "phc_mock", host: "https://posthog.test" },
    otlp: { endpoint: "https://otlp.test/v1/logs" },
    alert: { url: "https://slo.test/hook", provider: "slack" },
  });
  on.record(record);
  await on.diagnostic({
    platform: "tauri",
    kind: "panic",
    version: "1.2.3",
    frames: [{ line: 10, column: 3 }],
  });
  const sent = new Set<string>();
  const deliver = alertDelivery(on, async (code) => {
    if (sent.has(code)) return false;
    sent.add(code);
    return true;
  });
  await deliver({ http_5xx: true, postgres: false });
  await deliver({ http_5xx: true, postgres: false });
  await waitFor(
    () => calls.length,
    (count) => count === 4,
    "mock telemetry deliveries",
  );
  for (const { body } of calls) {
    expect(body).not.toContain("concealed");
    expect(body).not.toContain("private-user-body");
    expect(body).not.toContain("private-space");
  }
});
