import { createHmac, timingSafeEqual } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { requireWorkspaceAccess } from "../access";
import type { Db, Tx } from "@kipivo/db/factory";
import { billingEvents, billingPlans, stripeRefunds, subscriptions } from "@kipivo/db/schema";
import { availableCredits, grantCredits, lockBillingWorkspace, refundTopUp } from "./credits";
import { monthStart, planCatalog, quotaUsage, workspacePlan } from "./entitlements";

const identifier = z.string().regex(/^[a-z]+_[a-zA-Z0-9_]{1,240}$/);
const positive = z.number().int().positive();
const currencyCode = z.literal("usd");
const price = identifier.refine((value) => value.startsWith("price_"));
const state = z.enum(["active", "past_due", "canceled", "trialing"]);
const epoch = positive.max(253402300799);
const timestamp = (seconds: number) => new Date(seconds * 1000);
const customerDto = z.object({ id: identifier });
const checkoutDto = z.object({
  url: z.url().refine((url) => new URL(url).origin === "https://checkout.stripe.com"),
});
const portalDto = z.object({
  url: z.url().refine((url) => new URL(url).origin === "https://billing.stripe.com"),
});
const linesDto = z.object({
  data: z.array(z.object({ price: z.object({ id: price }), quantity: positive })),
});
const purchaseDto = z.object({
  id: identifier,
  customer: identifier,
  payment_intent: identifier,
  mode: z.literal("payment"),
  payment_status: z.literal("paid"),
  amount_total: positive,
  currency: currencyCode,
});
const subscriptionDto = z.object({
  id: identifier,
  customer: identifier,
  status: z.string(),
  current_period_start: epoch,
  current_period_end: epoch,
  items: linesDto,
});
const invoiceDto = z.object({
  id: identifier,
  customer: identifier,
  subscription: identifier,
  status: z.literal("paid"),
  billing_reason: z.enum(["subscription_create", "subscription_cycle"]),
  currency: currencyCode,
});
const invoiceLines = z.object({
  has_more: z.literal(false),
  data: z.array(
    z.object({
      type: z.string(),
      proration: z.boolean(),
      price: z.object({ id: price }).nullable(),
      period: z.object({ start: epoch, end: epoch }),
    }),
  ),
});
const refundDto = z.object({
  payment_intent: identifier,
  amount_refunded: positive,
  currency: currencyCode,
});
const stripeEvent = z.object({
  id: identifier,
  type: z.string(),
  data: z.object({ object: z.unknown() }),
});

const pack = z.strictObject({
  priceId: price,
  amountMinor: positive,
  microcents: positive,
});

export const billingCatalog = z
  .strictObject({
    plans: planCatalog,
    prices: z.strictObject({ pro: price, team: price }),
    packs: z.record(z.string().regex(/^[a-z0-9-]{1,24}$/), pack),
    graceDays: z.number().int().min(0).max(30),
    sandboxMicrocentsPerSecond: positive,
  })
  .refine((value) => {
    const allPrices = [
      ...Object.values(value.prices),
      ...Object.values(value.packs).map((pack) => pack.priceId),
    ];
    return allPrices.length === new Set(allPrices).size;
  }, "Each purchase needs a distinct Stripe Price");

export type BillingOptions = {
  apiKey: string;
  webhookSecret: string;
  catalog: z.infer<typeof billingCatalog>;
  fetch?: typeof globalThis.fetch;
};

const stripeOrigin = "https://api.stripe.com";
const maxEventAge = 300;

export function validStripeSignature(
  secret: string,
  body: string,
  header: string | null,
  now = Date.now(),
) {
  if (!header || header.length > 2_000) return false;
  const parts = header.split(",").map((field) => field.trim().split("=", 2) as [string, string]);
  const times = parts.filter(([key]) => key === "t");
  const time = times[0]?.[1] ?? "";
  if (
    times.length !== 1 ||
    !/^\d{1,12}$/.test(time) ||
    Math.abs(now / 1000 - Number(time)) > maxEventAge
  ) {
    return false;
  }
  const expected = createHmac("sha256", secret).update(time).update(".").update(body).digest();
  let valid = false;
  for (const [key, value] of parts) {
    if (key === "v1" && /^[a-f0-9]{64}$/i.test(value)) {
      valid = timingSafeEqual(expected, Buffer.from(value, "hex")) || valid;
    }
  }
  return valid;
}

export function createStripeBilling(db: Db, options: BillingOptions, baseUrl: string) {
  const { catalog } = options;
  const request = options.fetch ?? fetch;
  const origin = new URL(baseUrl).origin;
  const codeForPrice = (priceId: string) =>
    (["pro", "team"] as const).find((code) => catalog.prices[code] === priceId);

  async function stripe(path: string, params?: Record<string, string>, key?: string) {
    try {
      const response = await request(new URL(path, stripeOrigin), {
        method: params ? "POST" : "GET",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          "Stripe-Version": "2024-10-28.acacia",
          ...(params && { "Content-Type": "application/x-www-form-urlencoded" }),
          ...(key && { "Idempotency-Key": key }),
        },
        body: params && new URLSearchParams(params),
      });
      if (response.ok) return (await response.json()) as unknown;
    } catch {
      // Upstream bodies may contain billing details and are never logged.
    }
    throw new ORPCError("BAD_GATEWAY");
  }

  async function customer(workspaceId: string) {
    return db.transaction(async (tx) => {
      await lockBillingWorkspace(tx, workspaceId);
      const [current] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.workspaceId, workspaceId));
      if (current) return current;
      const { id } = customerDto.parse(
        await stripe(
          "/v1/customers",
          {
            "metadata[workspaceId]": workspaceId,
          },
          `kipivo-workspace-${workspaceId}`,
        ),
      );
      const [created] = await tx
        .insert(subscriptions)
        .values({ workspaceId, customerId: id, code: "free" })
        .returning();
      if (!created) throw new Error("Billing customer unavailable");
      return created;
    });
  }

  async function paidInvoice(tx: Tx, event: unknown) {
    const parsed = invoiceDto.safeParse(event);
    if (!parsed.success) return;
    const invoice = parsed.data;
    const [scope] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.customerId, invoice.customer));
    if (!scope) return;
    const lines = invoiceLines.parse(await stripe(`/v1/invoices/${invoice.id}/lines?limit=100`));
    const covered = lines.data.filter(
      (line) => line.type === "subscription" && !line.proration && line.price,
    );
    if (covered.length !== 1 || !covered[0]?.price) return;
    const { period, price } = covered[0];
    const code = codeForPrice(price.id);
    if (!code) return;
    const [plan] = await tx.select().from(billingPlans).where(eq(billingPlans.code, code));
    if (!plan) throw new Error("Billing plan unavailable");
    await grantCredits(tx, {
      workspaceId: scope.workspaceId,
      source: `${invoice.subscription}:${period.start}`,
      kind: "monthly",
      amount: plan.monthlyMicrocents,
      startsAt: timestamp(period.start),
      expiresAt: timestamp(period.end),
    });
    await syncSubscription(tx, invoice.subscription);
  }

  async function syncSubscription(tx: Tx, subscriptionId: string) {
    const subscription = subscriptionDto.parse(await stripe(`/v1/subscriptions/${subscriptionId}`));
    const [scope] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.customerId, subscription.customer));
    if (!scope) return;
    await lockBillingWorkspace(tx, scope.workspaceId);
    const [current] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.workspaceId, scope.workspaceId));
    if (!current) return;
    const code = codeForPrice(subscription.items.data[0]?.price.id ?? "");
    if (!code || subscription.items.data.length !== 1 || subscription.items.data[0]?.quantity !== 1)
      return;
    const status = state.safeParse(subscription.status).data ?? "canceled";
    if (
      current.subscriptionId &&
      subscription.id !== current.subscriptionId &&
      current.status !== "canceled" &&
      current.periodEnd &&
      current.periodEnd > new Date()
    )
      return;
    if (
      current.subscriptionId &&
      subscription.id !== current.subscriptionId &&
      current.periodStart &&
      current.periodStart >= timestamp(subscription.current_period_start)
    )
      return;
    const periodStart = timestamp(subscription.current_period_start);
    const freshGrace =
      !current.graceEndsAt || (current.periodStart && current.periodStart < periodStart);
    await tx
      .update(subscriptions)
      .set({
        code,
        status,
        subscriptionId: subscription.id,
        periodStart,
        periodEnd: timestamp(subscription.current_period_end),
        graceEndsAt:
          status === "past_due"
            ? freshGrace
              ? new Date(Date.now() + catalog.graceDays * 86_400_000)
              : current.graceEndsAt
            : null,
        lastEventAt: new Date(),
      })
      .where(eq(subscriptions.id, current.id));
  }

  async function paidPurchase(tx: Tx, event: unknown) {
    const parsed = purchaseDto.safeParse(event);
    if (!parsed.success) return;
    const purchase = parsed.data;
    const [scope] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.customerId, purchase.customer));
    if (!scope) return;
    const { data } = linesDto.parse(
      await stripe(`/v1/checkout/sessions/${purchase.id}/line_items?limit=2`),
    );
    if (data.length !== 1 || data[0]?.quantity !== 1) return;
    const pack = Object.values(catalog.packs).find((pack) => pack.priceId === data[0]?.price.id);
    if (!pack || pack.amountMinor !== purchase.amount_total) return;
    await lockPayment(tx, purchase.payment_intent);
    await grantCredits(tx, {
      workspaceId: scope.workspaceId,
      kind: "top_up",
      source: purchase.payment_intent,
      amount: pack.microcents,
      purchaseAmount: purchase.amount_total,
      currency: purchase.currency,
    });
    const [refund] = await tx
      .select()
      .from(stripeRefunds)
      .where(eq(stripeRefunds.paymentId, purchase.payment_intent));
    if (refund) await refundTopUp(tx, refund.paymentId, refund.currency, refund.amount);
  }

  async function lockPayment(tx: Tx, paymentId: string) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`kipivo:stripe:${paymentId}`}, 0))`,
    );
  }

  async function refundPurchase(tx: Tx, event: unknown) {
    const parsed = refundDto.safeParse(event);
    if (!parsed.success) return;
    const { payment_intent: paymentId, currency, amount_refunded: amount } = parsed.data;
    await lockPayment(tx, paymentId);
    await tx
      .insert(stripeRefunds)
      .values({ paymentId, currency, amount })
      .onConflictDoUpdate({
        target: stripeRefunds.paymentId,
        set: { amount: sql`greatest(${stripeRefunds.amount}, ${amount})` },
      });
    await refundTopUp(tx, paymentId, currency, amount);
  }

  return {
    async overview(userId: string, workspaceId: string) {
      const member = await requireWorkspaceAccess(db, userId, workspaceId);
      const now = new Date();
      const { plan, subscription } = await workspacePlan(db, workspaceId, now);
      const [credits, usage] = await Promise.all([
        availableCredits(db, workspaceId, now),
        quotaUsage(
          db,
          workspaceId,
          subscription?.periodStart && plan.code !== "free"
            ? subscription.periodStart
            : monthStart(now),
        ),
      ]);
      return {
        enabled: true as const,
        plan,
        usage,
        credits,
        canManage: member.role === "owner",
        hasCustomer: !!subscription,
        hasSubscription: !!subscription?.subscriptionId && subscription.status !== "canceled",
        periodEnd: subscription?.periodEnd?.toISOString() ?? null,
        packs: Object.entries(catalog.packs).map(([id, { amountMinor, microcents }]) => ({
          id,
          amountMinor,
          microcents,
        })),
      };
    },
    async checkout(
      userId: string,
      workspaceId: string,
      offer: { type: "plan" | "top_up"; id: string },
    ) {
      await requireWorkspaceAccess(db, userId, workspaceId, "owner");
      const code = offer.id === "pro" || offer.id === "team" ? offer.id : undefined;
      const priceId =
        offer.type === "plan" ? code && catalog.prices[code] : catalog.packs[offer.id]?.priceId;
      if (!priceId) throw new ORPCError("BAD_REQUEST");
      const account = await customer(workspaceId);
      if (offer.type === "plan" && account.subscriptionId && account.status !== "canceled") {
        throw new ORPCError("CONFLICT");
      }
      return checkoutDto.parse(
        await stripe(
          "/v1/checkout/sessions",
          {
            customer: account.customerId,
            mode: offer.type === "plan" ? "subscription" : "payment",
            "line_items[0][price]": priceId,
            "line_items[0][quantity]": "1",
            success_url: `${origin}/console/workspaces/${workspaceId}/settings`,
            cancel_url: `${origin}/console/workspaces/${workspaceId}/settings`,
          },
          offer.type === "plan"
            ? `kipivo-plan-${account.id}-${priceId}-${Math.floor(Date.now() / 1_800_000)}`
            : undefined,
        ),
      );
    },
    async portal(userId: string, workspaceId: string) {
      await requireWorkspaceAccess(db, userId, workspaceId, "owner");
      const [account] = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.workspaceId, workspaceId));
      if (!account) throw new ORPCError("NOT_FOUND");
      return portalDto.parse(
        await stripe("/v1/billing_portal/sessions", {
          customer: account.customerId,
          return_url: `${origin}/console/workspaces/${workspaceId}/settings`,
        }),
      );
    },
    async receive(request: Request) {
      const body = await request.text();
      if (
        !validStripeSignature(options.webhookSecret, body, request.headers.get("stripe-signature"))
      ) {
        return new Response(null, { status: 401 });
      }
      const event = stripeEvent.safeParse(await new Response(body).json().catch(() => null));
      if (!event.success) return new Response(null, { status: 400 });
      const { id, type, data } = event.data;
      await db.transaction(async (tx) => {
        const [claim] = await tx
          .insert(billingEvents)
          .values({ id })
          .onConflictDoNothing()
          .returning();
        if (!claim) return;
        if (type === "invoice.paid") await paidInvoice(tx, data.object);
        else if (
          type === "checkout.session.completed" ||
          type === "checkout.session.async_payment_succeeded"
        ) {
          await paidPurchase(tx, data.object);
        } else if (type === "charge.refunded") await refundPurchase(tx, data.object);
        else if (type.startsWith("customer.subscription.")) {
          const parsed = customerDto.safeParse(data.object);
          if (parsed.success) await syncSubscription(tx, parsed.data.id);
        }
      });
      return new Response(null, { status: 204 });
    },
  };
}

export type StripeBilling = ReturnType<typeof createStripeBilling>;
