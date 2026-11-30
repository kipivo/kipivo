import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { id, time } from "./columns";
import { workspaces } from "./inventory";

export const stripeRefunds = pgTable("stripe_refunds", {
  paymentId: text("payment_id").primaryKey(),
  currency: text("currency").notNull(),
  amount: bigint("amount", { mode: "number" }).notNull(),
});

const amount = (name: string) => bigint(name, { mode: "number" });
const workspace = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

export const billingPlanCode = pgEnum("billing_plan_code", ["free", "pro", "team"]);
export const billingState = pgEnum("billing_state", ["active", "past_due", "canceled", "trialing"]);
export const creditKind = pgEnum("credit_kind", ["monthly", "timed", "top_up"]);
export const billingSource = pgEnum("billing_source", ["byok", "hosted"]);
export const billingPlans = pgTable("billing_plans", {
  code: billingPlanCode("code").primaryKey(),
  maxBots: integer("max_bots").notNull(),
  maxConcurrentRuns: integer("max_concurrent_runs").notNull(),
  monthlyMicrocents: amount("monthly_microcents").notNull(),
  maxFileBytes: amount("max_file_bytes").notNull(),
  sandboxMinutes: integer("sandbox_minutes").notNull(),
  retentionDays: integer("retention_days").notNull(),
});

export const billingConfiguration = pgTable(
  "billing_configuration",
  {
    enabled: boolean("enabled").primaryKey(),
  },
  (table) => [check("billing_configuration_singleton", sql`${table.enabled}`)],
);

export const subscriptions = pgTable("subscriptions", {
  id: id(),
  workspaceId: workspace().unique(),
  code: billingPlanCode("plan_code")
    .notNull()
    .references(() => billingPlans.code),
  customerId: text("stripe_customer_id").notNull().unique(),
  subscriptionId: text("stripe_subscription_id").unique(),
  status: billingState("status").notNull().default("trialing"),
  periodStart: time("current_period_start"),
  periodEnd: time("current_period_end"),
  graceEndsAt: time("grace_ends_at"),
  lastEventAt: time("last_event_at"),
});

export const billingEvents = pgTable("billing_events", {
  id: text("stripe_event_id").primaryKey(),
  receivedAt: time("received_at").defaultNow().notNull(),
});

export const creditBuckets = pgTable(
  "credit_buckets",
  {
    id: id(),
    workspaceId: workspace(),
    kind: creditKind("kind").notNull(),
    source: text("source").notNull(),
    granted: amount("granted").notNull(),
    available: amount("available").notNull(),
    refunded: amount("refunded").notNull().default(0),
    refundDebt: amount("refund_debt").notNull().default(0),
    purchaseAmount: amount("purchase_amount"),
    currency: text("currency"),
    startsAt: time("starts_at").notNull().defaultNow(),
    expiresAt: time("expires_at"),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    unique("credit_buckets_source_key").on(table.kind, table.source),
    index("credit_buckets_workspace_idx").on(table.workspaceId, table.kind, table.expiresAt),
    check(
      "credit_buckets_bounds",
      sql`${table.available} >= 0 and ${table.refunded} >= 0 and ${table.refundDebt} >= 0 and ${table.available} + ${table.refunded} <= ${table.granted}`,
    ),
    check("credit_buckets_expiry", sql`(${table.expiresAt} is null) = (${table.kind} = 'top_up')`),
  ],
);

export type CreditAllocation = { bucketId: string; amount: number };
export const creditReservations = pgTable(
  "credit_reservations",
  {
    id: uuid("id").primaryKey(),
    workspaceId: workspace(),
    amount: amount("amount").notNull(),
    allocations: jsonb("allocations").$type<CreditAllocation[]>().notNull(),
    charged: amount("charged"),
    expiresAt: time("expires_at").notNull(),
    finishedAt: time("finished_at"),
  },
  (table) => [
    index("credit_reservations_pending_idx")
      .on(table.expiresAt)
      .where(sql`${table.finishedAt} is null`),
  ],
);

export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: id(),
    workspaceId: workspace(),
    bucketId: uuid("bucket_id")
      .notNull()
      .references(() => creditBuckets.id, { onDelete: "cascade" }),
    reservationId: uuid("reservation_id").references(() => creditReservations.id, {
      onDelete: "cascade",
    }),
    kind: text("kind", { enum: ["grant", "reserve", "release", "refund"] }).notNull(),
    delta: amount("delta").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [index("credit_ledger_workspace_idx").on(table.workspaceId, table.createdAt)],
);

export const modelPricing = pgTable(
  "model_pricing",
  {
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    effectiveFrom: time("effective_from").notNull(),
    input: integer("input_cents_per_million").notNull(),
    output: integer("output_cents_per_million").notNull(),
    cacheRead: integer("cache_read_cents_per_million").notNull(),
    cacheWrite: integer("cache_write_cents_per_million").notNull(),
    reasoning: integer("reasoning_cents_per_million").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.model, table.effectiveFrom] }),
    check(
      "model_pricing_nonnegative",
      sql`least(${table.input}, ${table.output}, ${table.cacheRead}, ${table.cacheWrite}, ${table.reasoning}) >= 0`,
    ),
  ],
);
