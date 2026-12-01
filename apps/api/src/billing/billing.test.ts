import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { harness, login, scenario } from "../../test/harness";
import { spendingMeter } from "../agent/limits";
import {
  creditBuckets,
  modelPricing,
  runners,
  sandboxComputers,
  usageLedger,
  workspaces,
} from "@kipivo/db/schema";
import {
  availableCredits,
  finishCredits,
  grantCredits,
  refundTopUp,
  reserveCredits,
} from "./credits";
import { configureEntitlements } from "./entitlements";
import { tokenCharge } from "./pricing";
import { createSandboxMeter } from "./sandbox-meter";
import { billingCatalog } from "./stripe";

const quota = {
  maxBots: 1,
  maxConcurrentRuns: 1,
  monthlyMicrocents: 0,
  maxFileBytes: 1_000_000,
  sandboxMinutes: 10,
  retentionDays: 30,
};
const catalog = billingCatalog.parse({
  plans: { free: quota, pro: { ...quota, monthlyMicrocents: 6000, maxBots: 3 }, team: quota },
  prices: { pro: "price_pro", team: "price_team" },
  packs: { topup: { priceId: "price_topup", amountMinor: 500, microcents: 5000 } },
  graceDays: 4,
  sandboxMicrocentsPerSecond: 2,
});

test("FEFO reserves current monthly and timed grants first and a refund stays with its original purchase", async () => {
  const app = await harness();
  try {
    const {
      workspace: { id: workspaceId },
    } = await login(app.url);
    const current = new Date("2030-01-01T00:00:00Z");
    const monthlyExpiry = new Date("2030-02-01T00:00:00Z");
    const timedExpiry = new Date("2030-01-15T00:00:00Z");
    const id = Bun.randomUUIDv7();
    await app.db.transaction(async (tx) => {
      await grantCredits(tx, {
        kind: "timed",
        startsAt: current,
        expiresAt: timedExpiry,
        workspaceId,
        source: "ops-grant",
        amount: 200,
      });
      await grantCredits(tx, {
        kind: "monthly",
        startsAt: current,
        expiresAt: monthlyExpiry,
        workspaceId,
        source: "sub-pro:jan",
        amount: 300,
      });
      await grantCredits(tx, {
        kind: "top_up",
        workspaceId,
        source: "pi_purchase",
        amount: 800,
        purchaseAmount: 400,
        currency: "usd",
      });
      await reserveCredits(tx, workspaceId, id, 600, monthlyExpiry, current);
    });
    const balances = async () =>
      Object.fromEntries(
        (await app.db.select().from(creditBuckets)).map(({ kind, available }) => [kind, available]),
      );
    expect(await balances()).toEqual({ monthly: 0, timed: 0, top_up: 700 });
    await app.db.transaction((tx) => finishCredits(tx, workspaceId, id, 0, monthlyExpiry));
    expect(await balances()).toEqual({ monthly: 300, timed: 200, top_up: 800 });
    expect(await availableCredits(app.db, workspaceId, monthlyExpiry)).toEqual({
      available: 800,
      refundDebt: 0,
    });
    await app.db.transaction(async (tx) => {
      await refundTopUp(tx, "pi_purchase", "usd", 100);
      await refundTopUp(tx, "pi_purchase", "usd", 100);
      await refundTopUp(tx, "pi_purchase", "usd", 80);
    });
    expect(await availableCredits(app.db, workspaceId, monthlyExpiry)).toEqual({
      available: 600,
      refundDebt: 0,
    });
  } finally {
    await app.close();
  }
});

test("only hosted usage atomically reserves and settles versioned token prices", async () => {
  const app = await harness();
  try {
    const { workspace } = await login(app.url);
    const [owner] = await app.db.select().from(workspaces).where(eq(workspaces.id, workspace.id));
    const actor = { workspaceId: workspace.id, userId: owner!.ownerId };
    const rates = { input: 5, output: 10, cacheRead: 2, cacheWrite: 9, reasoning: 15 };
    const model = { provider: "mock", model: "price-probe", maxInput: 100, maxOutput: 50 };
    await configureEntitlements(app.db, catalog.plans);
    await app.db.insert(modelPricing).values({
      ...rates,
      provider: model.provider,
      model: model.model,
      effectiveFrom: new Date(0),
    });
    await app.db.transaction((tx) =>
      grantCredits(tx, {
        workspaceId: workspace.id,
        kind: "top_up",
        source: "pi_race",
        amount: 2000,
        purchaseAmount: 10,
        currency: "usd",
      }),
    );
    const byok = await spendingMeter(app.db, actor, "byok")(model);
    await byok.settle({ input: 20, output: 15, cacheRead: 5, cacheWrite: 3, reasoning: 5 });
    expect((await availableCredits(app.db, workspace.id)).available).toBe(2000);

    const reserve = spendingMeter(app.db, actor, "hosted");
    const outcomes = await Promise.allSettled([reserve(model), reserve(model)]);
    expect(outcomes.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await availableCredits(app.db, workspace.id)).available).toBe(350);
    const winner = outcomes.find((result) => result.status === "fulfilled");
    if (winner?.status !== "fulfilled") throw new Error("Missing reservation");
    const usage = { input: 20, output: 15, cacheRead: 5, cacheWrite: 3, reasoning: 5 };
    const actual = tokenCharge(usage, rates);
    expect(actual).toBe(272);
    await app.db.insert(modelPricing).values({
      ...rates,
      input: 100,
      provider: model.provider,
      model: model.model,
      effectiveFrom: new Date(),
    });
    await winner.value.settle(usage);
    expect((await availableCredits(app.db, workspace.id)).available).toBe(2000 - actual);
    const [hosted] = await app.db
      .select()
      .from(usageLedger)
      .where(eq(usageLedger.billingSource, "hosted"));
    expect(hosted).toMatchObject({
      cacheReadTokens: 5,
      cacheWriteTokens: 3,
      reasoningTokens: 5,
      estimatedMicrocents: actual,
    });
    const cheap = { ...model, maxInput: 1, maxOutput: 1 };
    await (await reserve(cheap)).release();
    expect((await availableCredits(app.db, workspace.id)).available).toBe(2000 - actual);
  } finally {
    await app.close();
  }
});

test("sandbox seconds settle at the paid rate and inactive control planes bypass quotas", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const disabled = await actor.client.billing.overview({ workspaceId: actor.workspace.id });
    expect(disabled).toEqual({ enabled: false });
    for (const name of ["One", "Two"]) {
      await actor.client.bots.create({
        workspaceId: actor.workspace.id,
        name,
        defaultExecutor: "mock",
        rolePrompt: "Mock only",
      });
    }
    await configureEntitlements(app.db, catalog.plans);
    await expect(
      actor.client.bots.create({
        workspaceId: actor.workspace.id,
        name: "Three",
        defaultExecutor: "mock",
        rolePrompt: "Mock only",
      }),
    ).rejects.toMatchObject({ code: "BILLING_QUOTA_EXCEEDED" });
    await actor.client.runs.create({ taskId: actor.task.id, executor: "mock" });
    await expect(
      actor.client.runs.create({
        taskId: actor.task.id,
        executor: "mock",
      }),
    ).rejects.toMatchObject({ code: "BILLING_QUOTA_EXCEEDED" });

    const workspaceId = actor.workspace.id;
    const [runner] = await app.db
      .insert(runners)
      .values({ workspaceId, name: "Mock Fly", kind: "sandbox" })
      .returning();
    const [computer] = await app.db
      .insert(sandboxComputers)
      .values({
        workspaceId,
        runnerId: runner!.id,
        scope: "team",
        name: "Mock Fly",
        provider: "fly",
      })
      .returning();
    await app.db.transaction((tx) =>
      grantCredits(tx, {
        workspaceId,
        kind: "top_up",
        source: "pi_sandbox",
        amount: 700,
        purchaseAmount: 7,
        currency: "usd",
      }),
    );
    const meter = createSandboxMeter(app.db, 2);
    const start = new Date();
    await meter.start(computer!, start);
    expect((await availableCredits(app.db, workspaceId)).available).toBe(100);
    await meter.stop(computer!, new Date(start.getTime() + 15_000));
    expect((await availableCredits(app.db, workspaceId)).available).toBe(670);
    const [usage] = await app.db.select().from(usageLedger).where(eq(usageLedger.provider, "fly"));
    expect(usage).toMatchObject({ sandboxSeconds: 15, estimatedMicrocents: 30 });
  } finally {
    await app.close();
  }
});

test("signed Stripe payments and refunds are idempotent and monthly grants expire", async () => {
  const webhookSecret = "whsec_mock_signing";
  const start = Math.floor(Date.now() / 1000) - 3600;
  const end = start + 30 * 86400;
  const request = (async (url: URL) => {
    if (url.origin !== "https://api.stripe.com") throw new Error("Unexpected mock host");
    const result = (() => {
      switch (url.pathname) {
        case "/v1/customers":
          return { id: "cus_test" };
        case "/v1/checkout/sessions":
          return { url: "https://checkout.stripe.com/c/pay/mock" };
        case "/v1/checkout/sessions/cs_test/line_items":
          return { data: [{ price: { id: "price_topup" }, quantity: 1 }] };
        case "/v1/invoices/in_test/lines":
          return {
            data: [
              {
                type: "subscription",
                proration: false,
                price: { id: "price_pro" },
                period: { start, end },
              },
            ],
            has_more: false,
          };
        case "/v1/subscriptions/sub_test":
          return {
            id: "sub_test",
            customer: "cus_test",
            status: "active",
            current_period_start: start,
            current_period_end: end,
            items: { data: [{ price: { id: "price_pro" }, quantity: 1 }] },
          };
        default:
          throw new Error("Unexpected Stripe mock request");
      }
    })();
    return Response.json(result);
  }) as unknown as typeof fetch;
  const app = await harness({
    billing: { apiKey: "sk_test_mock", webhookSecret, catalog, fetch: request },
  });
  try {
    const { client, workspace } = await login(app.url);
    const workspaceId = workspace.id;
    const checkout = await client.billing.checkout({
      workspaceId,
      offer: { type: "top_up", id: "topup" },
    });
    expect(checkout.url).toBe("https://checkout.stripe.com/c/pay/mock");
    const stranger = await login(app.url);
    await expect(stranger.client.billing.portal({ workspaceId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    async function webhook(id: string, type: string, object: object, sign = true) {
      const body = JSON.stringify({ id, type, data: { object } });
      const seconds = Math.floor(Date.now() / 1000);
      const digest = createHmac("sha256", sign ? webhookSecret : "bad")
        .update(`${seconds}.${body}`)
        .digest("hex");
      return fetch(new URL("/api/stripe/webhook", app.url), {
        method: "POST",
        headers: { "Stripe-Signature": `t=${seconds},v1=${digest}` },
        body,
      });
    }

    const session = {
      id: "cs_test",
      customer: "cus_test",
      payment_intent: "pi_test",
      currency: "usd",
      amount_total: 500,
      mode: "payment",
      payment_status: "paid",
    };
    expect((await webhook("evt_topup", "checkout.session.completed", session, false)).status).toBe(
      401,
    );
    expect(
      (
        await webhook("evt_refund", "charge.refunded", {
          payment_intent: "pi_test",
          currency: "usd",
          amount_refunded: 125,
        })
      ).status,
    ).toBe(204);
    expect((await webhook("evt_topup", "checkout.session.completed", session)).status).toBe(204);
    expect((await webhook("evt_topup", "checkout.session.completed", session)).status).toBe(204);
    expect(
      (await webhook("evt_delayed_topup", "checkout.session.async_payment_succeeded", session))
        .status,
    ).toBe(204);
    const invoice = {
      id: "in_test",
      customer: "cus_test",
      subscription: "sub_test",
      currency: "usd",
      billing_reason: "subscription_cycle",
      status: "paid",
    };
    expect((await webhook("evt_month", "invoice.paid", invoice)).status).toBe(204);
    expect((await webhook("evt_month_duplicate", "invoice.paid", invoice)).status).toBe(204);
    expect(await client.billing.overview({ workspaceId })).toMatchObject({
      enabled: true,
      plan: { code: "pro" },
      credits: { available: 9750, refundDebt: 0 },
    });
    expect((await availableCredits(app.db, workspaceId, new Date(end * 1000))).available).toBe(
      3750,
    );
  } finally {
    await app.close();
  }
});
