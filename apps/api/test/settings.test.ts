import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { BotRuntime } from "@kipivo/agent-runtime";
import { toolLoopGuard } from "@kipivo/agent-runtime/metering";
import { spendingMeter } from "../src/agent/limits";
import { providerCredentials, usageLedger, workspaces } from "@kipivo/db/schema";
import { harness, login, waitFor } from "./harness";

const model = {
  provider: "fixture",
  model: "fixture-model",
  maxInput: 100,
  maxOutput: 100,
  rates: { inputCentsPerMillion: 5_000, outputCentsPerMillion: 5_000 },
};

test("BYOK keys are private and account preferences are overridden per workspace", async () => {
  const app = await harness();
  try {
    const { client, workspace } = await login(app.url);
    const other = await login(app.url);
    const apiKey = "fixture-1234567890";
    const key = await client.settings.addCredential({
      provider: "openai",
      label: "Fixture",
      baseUrl: null,
      apiKey,
      ...model.rates,
    });
    expect(key.keyHint).toBe("••••7890");
    expect(JSON.stringify(key)).not.toContain(apiKey);
    const [stored] = await app.db
      .select()
      .from(providerCredentials)
      .where(eq(providerCredentials.id, key.id));
    expect(stored?.encryptedApiKey).toBeTruthy();
    expect(stored?.encryptedApiKey).not.toContain(apiKey);
    expect(await other.client.settings.listCredentials({})).toEqual([]);
    await expect(
      other.client.settings.removeCredential({ credentialId: key.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      other.client.settings.testCredential({ credentialId: key.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(other.client.settings.saveAccount({ credentialId: key.id })).rejects.toMatchObject(
      { code: "NOT_FOUND" },
    );
    await expect(
      client.settings.addCredential({
        provider: "openai_compatible",
        label: "Fixture",
        baseUrl: "http://fixture.invalid",
        apiKey,
        ...model.rates,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await client.settings.saveAccount({
      credentialId: key.id,
      defaultModel: model.model,
      defaultApprovalMode: "never",
      dailySpendLimitCents: 5,
    });
    await client.settings.saveWorkspace({
      workspaceId: workspace.id,
      defaultApprovalMode: "auto",
      dailySpendLimitCents: 2,
    });
    const settings = await client.settings.get({ workspaceId: workspace.id });
    expect(settings.account).toMatchObject({
      defaultApprovalMode: "never",
      dailySpendLimitCents: 5,
    });
    expect(settings.effective).toMatchObject({
      credentialId: key.id,
      defaultModel: model.model,
      defaultApprovalMode: "auto",
      dailySpendLimitCents: 2,
    });
    await client.settings.removeCredential({ credentialId: key.id });
    expect(
      (await client.settings.get({ workspaceId: workspace.id })).effective.credentialId,
    ).toBeNull();
  } finally {
    await app.close();
  }
});

test("concurrent reservations share the hard budget and settled costs appear in usage", async () => {
  const app = await harness();
  try {
    const { client, workspace } = await login(app.url);
    await client.settings.saveAccount({ dailySpendLimitCents: 1 });
    const [row] = await app.db.select().from(workspaces).where(eq(workspaces.id, workspace.id));
    const reserve = spendingMeter(app.db, { userId: row!.ownerId, workspaceId: workspace.id });
    const [a, b] = await Promise.allSettled([reserve(model), reserve(model)]);
    const results = [a, b];
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    for (const result of results) {
      if (result.status === "fulfilled") await result.value.settle({ input: 30, output: 10 });
      else expect(result.reason).toMatchObject({ code: "spending_limit_reached" });
    }
    expect(await client.settings.usage({ workspaceId: workspace.id })).toMatchObject({
      todayCents: 0.2,
      monthCents: 0.2,
      models: [{ model: model.model, inputTokens: 30, outputTokens: 10 }],
    });
  } finally {
    await app.close();
  }
});

test("failed and orphaned reservations free budget without erasing settled or active usage", async () => {
  const app = await harness();
  try {
    const { client, workspace } = await login(app.url);
    const [space] = await app.db.select().from(workspaces).where(eq(workspaces.id, workspace.id));
    const reserve = spendingMeter(app.db, { userId: space!.ownerId, workspaceId: workspace.id });
    await client.settings.saveAccount({ dailySpendLimitCents: 1, monthlySpendLimitCents: 1 });

    const failed = await reserve(model);
    await failed.release();
    await failed.release();
    await failed.settle({ input: 1, output: 1 });
    expect(await client.settings.usage({ workspaceId: workspace.id })).toMatchObject({
      monthCents: 0,
    });

    const orphan = await reserve(model);
    const [row] = await app.db.select().from(usageLedger);
    await expect(reserve(model)).rejects.toMatchObject({ code: "spending_limit_reached" });
    await app.db
      .update(usageLedger)
      .set({ createdAt: new Date(Date.now() - 16 * 60_000) })
      .where(eq(usageLedger.id, row!.id));
    await waitFor(
      () => app.db.select().from(usageLedger),
      (rows) => !rows.length,
      "stale reservation cleanup",
    );
    await orphan.settle({ input: 1, output: 1 });

    const active = await reserve(model);
    await Bun.sleep(100);
    await expect(reserve(model)).rejects.toMatchObject({ code: "spending_limit_reached" });
    await active.settle({ input: 0, output: 0 });
    await active.release();
    await app.db.update(usageLedger).set({ createdAt: new Date(Date.now() - 16 * 60_000) });
    const [settled] = await app.db.select().from(usageLedger);
    if (!settled) throw new Error("Expected settled usage");
    expect(settled).toMatchObject({ estimatedMicrocents: 1_000_000, settledAt: expect.any(Date) });
    await Bun.sleep(100);
    expect(await app.db.select().from(usageLedger)).toEqual([settled]);
  } finally {
    await app.close();
  }
});

test("zero budget blocks the cloud model before inference in never approval mode and notifies only the owner", async () => {
  let inference = 0;
  const notices: Record<string, unknown>[] = [];
  const runtime: BotRuntime = {
    start(_input, hooks) {
      return {
        steer: () => false,
        result: (async () => {
          await hooks.reserveUsage!(model);
          inference++;
          return { text: "unexpected" };
        })(),
      };
    },
  };
  const app = await harness({
    settingsSecret: "fixture-settings-secret",
    botRuntime: runtime,
    push: {
      fetch: async (_url, init) => {
        notices.push(...JSON.parse(String(init.body)));
        return Response.json({ data: [{ status: "ok" }] });
      },
    },
  });
  try {
    const { client, workspace } = await login(app.url);
    const other = await login(app.url);
    await client.pushTokens.register({
      token: "ExpoPushToken[fixture-owner]",
      platform: "ios",
      locale: "zh",
    });
    await other.client.pushTokens.register({
      token: "ExpoPushToken[fixture-other]",
      platform: "android",
      locale: "en",
    });
    await client.settings.saveAccount({ monthlySpendLimitCents: 0, defaultApprovalMode: "never" });
    const bot = await client.bots.create({
      workspaceId: workspace.id,
      runtimeMode: "cloud_pi",
      name: "Fixture",
      rolePrompt: "Test budget",
      defaultExecutor: "mock",
    });
    expect(bot.approvalMode).toBe("never");
    for (const content of ["First", "Second"])
      await client.messages.send({ botId: bot.id, content, dispatch: false });
    await waitFor(
      () => client.messages.list({ botId: bot.id }),
      (messages) =>
        messages.filter((message) => message.failureCode === "spending_limit_reached").length === 2,
      "two failed Bot turns",
    );
    await waitFor(
      () => notices,
      (items) => items.length > 0,
      "budget push",
    );
    expect(notices).toEqual([
      expect.objectContaining({
        to: "ExpoPushToken[fixture-owner]",
        data: { type: "budget_limit", workspaceId: workspace.id, botId: bot.id },
      }),
    ]);
    expect(inference).toBe(0);
  } finally {
    await app.close();
  }
});

test("the tool guard stops repeated arguments and too many steps", () => {
  const repeat = toolLoopGuard(12, 2);
  expect(repeat("tool", { a: { x: 3, y: 4 }, b: 2 })).toBeUndefined();
  expect(repeat("tool", { b: 2, a: { y: 4, x: 3 } })).toBeUndefined();
  expect(repeat("tool", { a: { x: 3, y: 4 }, b: 2 })).toBe("loop_limit_reached");
  const steps = toolLoopGuard(2);
  expect(steps("tool", { n: 1 })).toBeUndefined();
  expect(steps("tool", { n: 2 })).toBeUndefined();
  expect(steps("tool", { n: 3 })).toBe("loop_limit_reached");
});
