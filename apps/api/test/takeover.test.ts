import { expect, test } from "bun:test";
import { approvalPushData } from "@kipivo/protocol";
import { eq } from "drizzle-orm";
import { createControlPlane } from "../src/app";
import { messages, runners, runs, sandboxComputers, workspaces } from "@kipivo/db/schema";
import { createTakeoverPush } from "../src/push";
import { closeRunTakeovers, createTakeoverService } from "../src/sandbox/takeover";
import { harness, post, scenario, testOrigin, waitFor } from "./harness";

const frame = { image: "YWJj", width: 1280, height: 800 };
const ownerToken = "ExpoPushToken[takeover_owner]";
const otherToken = "ExpoPushToken[takeover_other]";
const headersFor = (token: string) => new Headers({ authorization: `Bearer ${token}` });

function fakeBroker() {
  type Operation = { op: string; approvalId: string; leaseId?: string; input?: unknown };
  let lease: Pick<Operation, "approvalId" | "leaseId"> | undefined;
  const requests: { computerId: string; operation: Operation }[] = [];
  const expiresAt = new Date(Date.now() + 30_000).toISOString();
  const success = (result: unknown) => ({ ok: true, result });
  const failure = (code: string) => ({
    ok: false,
    error: { code, message: "broker-private-data" },
  });
  return {
    requests,
    expire: () => {
      lease = undefined;
    },
    async browser(computerId: string, request: unknown) {
      const operation = request as Operation;
      const { approvalId, leaseId, op } = operation;
      requests.push({ computerId, operation });
      if (op === "observe") return success(frame);
      if (op === "claim") {
        if (lease && (lease.approvalId !== approvalId || lease.leaseId !== leaseId)) {
          return failure("lease_busy");
        }
        lease = { approvalId, leaseId };
        return success({ expiresAt });
      }
      if (op === "revoke") {
        if (lease?.approvalId === approvalId) lease = undefined;
        return success({});
      }
      if (lease?.approvalId !== approvalId || lease?.leaseId !== leaseId)
        return failure("lease_lost");
      if (op === "renew") return success({ expiresAt });
      if (op === "release") lease = undefined;
      return success({});
    },
  };
}

async function fixture(
  { db, url }: Pick<Awaited<ReturnType<typeof harness>>, "db" | "url">,
  scope: "team" | "private",
) {
  const owner = await scenario(url);
  const other = await scenario(url);
  const bot = await owner.client.bots.create({
    workspaceId: owner.workspace.id,
    name: "Sandbox Bot",
    rolePrompt: "Use the mock runner",
    defaultExecutor: "mock",
    defaultProjectId: owner.project.id,
    approvalMode: "never",
  });
  const runnerId = owner.registration.runnerId;
  await db.update(runners).set({ kind: "sandbox" }).where(eq(runners.id, runnerId));
  const [computer] = await db
    .insert(sandboxComputers)
    .values({
      workspaceId: owner.workspace.id,
      runnerId,
      name: "Test Computer",
      scope,
      botId: scope === "private" ? bot.id : null,
      state: "running",
    })
    .returning();
  const [run] = await db
    .insert(runs)
    .values({
      taskId: owner.task.id,
      botId: bot.id,
      executor: "mock",
      status: "running",
      runnerId,
      sandboxComputerId: computer!.id,
    })
    .returning();
  const headers = headersFor(owner.registration.runnerToken);
  const approvalInput = { reason: "captcha" } as const;
  return { owner, other, bot, computer: computer!, run: run!, headers, approvalInput };
}

test("sandbox runner requests deduplicate one committed approval card and owner push", async () => {
  const app = await harness();
  try {
    const { owner, other, bot, computer, run, headers, approvalInput } = await fixture(app, "team");
    await owner.client.pushTokens.register({ token: ownerToken, platform: "ios" });
    await other.client.pushTokens.register({ token: otherToken, platform: "android" });
    const changed: string[][] = [];
    const sent: { to: string; body: string; data: unknown; committed: boolean }[] = [];
    const notifyTakeover = createTakeoverPush(app.db, {
      fetch: async (_url, init) => {
        const payload = JSON.parse(String(init.body)) as {
          to: string;
          body: string;
          data: unknown;
        }[];
        for (const { to, body, data } of payload) {
          const { approvalId } = approvalPushData.parse(data);
          const [card] = await app.db
            .select()
            .from(messages)
            .where(eq(messages.approvalId, approvalId));
          sent.push({ to, body, data, committed: card?.kind === "approval_card" });
        }
        return Response.json({ data: payload.map(() => ({ status: "ok" })) });
      },
    });
    const service = createTakeoverService({
      db: app.db,
      browser: fakeBroker().browser,
      notifyTakeover,
      changed: async (...ids) => {
        changed.push(ids);
      },
    });
    await expect(service.request(new Headers(), approvalInput)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      service.request(headersFor(other.registration.runnerToken), approvalInput),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      service.request(headers, { ...approvalInput, runId: run.id }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const replies = await Promise.all(
      Array.from({ length: 8 }, () => service.request(headers, approvalInput)),
    );
    const { approvalId } = replies[0]!;
    expect(replies.every((reply) => reply.approvalId === approvalId)).toBe(true);
    expect(await owner.client.approvals.get({ approvalId })).toMatchObject({
      id: approvalId,
      kind: "human_takeover",
      status: "pending",
      runId: run.id,
      payload: {
        computerId: computer.id,
        takeoverReason: "captcha",
        target: { kind: "tool", value: "browser.human_takeover" },
      },
    });
    await expect(
      owner.client.approvals.decide({ approvalId, decision: "approve" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const cards = await app.db.select().from(messages).where(eq(messages.approvalId, approvalId));
    expect(cards.map(({ botId, kind, runId }) => ({ botId, kind, runId }))).toEqual([
      { botId: bot.id, kind: "approval_card", runId: run.id },
    ]);
    await waitFor(
      () => sent.length,
      (length) => length > 0,
      "takeover Expo delivery",
    );
    expect(sent).toEqual([
      {
        committed: true,
        to: ownerToken,
        body: "A Bot needs you to take over its browser.",
        data: {
          type: "approval.requested",
          workspaceId: owner.workspace.id,
          botId: bot.id,
          approvalId,
        },
      },
    ]);
    expect(changed).toEqual([[owner.workspace.id, run.id]]);
  } finally {
    await app.close();
  }
});

test("takeover leases reject cross-Space use, invalid input, expired and mismatched calls", async () => {
  const app = await harness();
  try {
    const { owner, other, computer, run, headers, approvalInput } = await fixture(app, "private");
    const broker = fakeBroker();
    const service = createTakeoverService({
      db: app.db,
      browser: broker.browser,
      notifyTakeover() {},
      async changed() {},
    });
    const { approvalId } = await service.request(headers, approvalInput);
    const [ownerWorkspace] = await app.db
      .select({ ownerId: workspaces.ownerId })
      .from(workspaces)
      .where(eq(workspaces.id, owner.workspace.id));
    const [otherWorkspace] = await app.db
      .select({ ownerId: workspaces.ownerId })
      .from(workspaces)
      .where(eq(workspaces.id, other.workspace.id));
    const userId = ownerWorkspace!.ownerId;
    const otherId = otherWorkspace!.ownerId;
    const lease = { approvalId, leaseId: crypto.randomUUID() };
    await expect(service.observe(otherId, { approvalId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(service.takeover(otherId, lease)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(service.observe(userId, { approvalId: Bun.randomUUIDv7() })).rejects.toMatchObject(
      { code: "NOT_FOUND" },
    );
    await expect(
      service.input(userId, { ...lease, input: { type: "type", text: "a".repeat(2001) } }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(broker.requests).toEqual([]);
    expect(await service.observe(userId, { approvalId })).toEqual(frame);
    expect(await service.takeover(userId, lease)).toMatchObject({ leaseId: lease.leaseId });
    const wrongLease = { ...lease, leaseId: crypto.randomUUID() };
    await expect(service.takeover(userId, wrongLease)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Conflict",
    });
    await expect(service.release(userId, wrongLease)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await service.renew(userId, lease)).toMatchObject({ leaseId: lease.leaseId });
    expect(
      await service.input(userId, { ...lease, input: { type: "type", text: "mock input" } }),
    ).toEqual({});
    expect(broker.requests.at(-1)).toEqual({
      computerId: computer.id,
      operation: { op: "input", ...lease, input: { type: "text", text: "mock input" } },
    });
    broker.expire();
    await expect(service.renew(userId, lease)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      service.input(userId, { ...lease, input: { type: "key", key: "Enter" } }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await owner.client.approvals.get({ approvalId })).toMatchObject({ status: "pending" });

    expect(await service.takeover(userId, wrongLease)).toMatchObject({
      leaseId: wrongLease.leaseId,
    });
    expect(await service.release(userId, wrongLease)).toEqual({});
    expect(await owner.client.approvals.get({ approvalId })).toMatchObject({
      status: "approved",
      decidedBy: userId,
    });
    await expect(service.observe(userId, { approvalId })).rejects.toMatchObject({
      code: "CONFLICT",
    });

    const next = await service.request(headers, { reason: "login" });
    expect(next.approvalId).not.toBe(approvalId);
    await service.takeover(userId, { ...next, leaseId: crypto.randomUUID() });
    const revoke = await app.db.transaction((tx) => closeRunTakeovers(tx, run.id));
    expect(revoke).toEqual([{ ...next, computerId: computer.id }]);
    await service.revoke(revoke);
    expect(broker.requests.at(-1)?.operation).toEqual({ op: "revoke", ...next });
    expect(await owner.client.approvals.get(next)).toMatchObject({ status: "expired" });
    await expect(service.observe(userId, next)).rejects.toMatchObject({ code: "CONFLICT" });

    const stillPending = await service.request(headers, { reason: "passkey" });
    await app.db
      .update(runs)
      .set({ runnerId: other.registration.runnerId })
      .where(eq(runs.id, run.id));
    await expect(service.request(headers, approvalInput)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(service.observe(userId, stillPending)).rejects.toMatchObject({ code: "CONFLICT" });
  } finally {
    await app.close();
  }
});

test("runner HTTP and user RPC authorize browser frames and expire the card when the run stops", async () => {
  const app = await harness();
  const broker = fakeBroker();
  let server: Awaited<ReturnType<typeof createControlPlane>> | undefined;
  try {
    server = await createControlPlane({
      db: app.db,
      redisUrl: app.redisUrl,
      auth: {
        baseUrl: testOrigin,
        secret: "test-takeover-8197c7d1287793cb8427048f",
        devLogin: true,
      },
      sandbox: {
        registrationSecret: "test-computers-27f7e5a17a96cbc375fbd3af",
        controlPlaneUrl: testOrigin,
        provider: {
          kind: "docker",
          async start() {},
          async prepare() {
            return "/sandbox/mock";
          },
          async suspend() {
            return true;
          },
          browser: (machine, operation) => broker.browser(machine.id, operation),
        },
      },
    });
    const { owner, other, computer, run, headers, approvalInput } = await fixture(
      { db: app.db, url: server.url },
      "private",
    );
    const endpoint = "/internal/sandbox/takeover";
    expect((await post(server.url, endpoint, approvalInput)).status).toBe(401);
    expect(
      (await post(server.url, endpoint, approvalInput, headersFor(other.registration.runnerToken)))
        .status,
    ).toBe(403);
    const response = await post(server.url, endpoint, approvalInput, headers);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const { approvalId } = (await response.json()) as { approvalId: string };
    await expect(other.client.sandbox.observe({ approvalId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await owner.client.sandbox.observe({ approvalId })).toEqual(frame);
    const lease = { approvalId, leaseId: crypto.randomUUID() };
    expect(await owner.client.sandbox.takeover(lease)).toMatchObject({ leaseId: lease.leaseId });
    expect(
      await owner.client.sandbox.input({ ...lease, input: { type: "click", x: 8, y: 15 } }),
    ).toEqual({});
    expect(broker.requests.at(-1)?.computerId).toBe(computer.id);

    await owner.client.runs.cancel({ runId: run.id });
    expect(await owner.client.approvals.get({ approvalId })).toMatchObject({ status: "expired" });
    await expect(owner.client.sandbox.observe({ approvalId })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(
      owner.client.sandbox.input({ ...lease, input: { type: "key", key: "Enter" } }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await post(server.url, endpoint, approvalInput, headers)).status).toBe(409);
  } finally {
    await server?.close();
    await app.close();
  }
});
