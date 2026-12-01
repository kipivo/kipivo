import {
  finishCredits,
  InsufficientCredits,
  lockBillingWorkspace,
  reserveCredits,
} from "../billing/credits";
import { billingEnabled } from "../billing/entitlements";
import {
  currentModelPrice,
  maxTokenCharge,
  tokenCharge,
  type TokenUsage,
} from "../billing/pricing";
import type { BotLimitCode } from "@kipivo/protocol";
import { and, asc, eq, gte, isNull, lt, sql } from "drizzle-orm";
import type { Db, Tx } from "@kipivo/db/factory";
import { modelOperations, usageLedger, user, workspaces } from "@kipivo/db/schema";
import { spendingSettings } from "../settings/account";
import { BotRuntimeError } from "./runtime";

export type ModelRates = { inputCentsPerMillion: number; outputCentsPerMillion: number };
export type MeteredModel = {
  provider: string;
  model: string;
  maxInput: number;
  maxOutput: number;
  rates?: ModelRates;
};
type ModelUsage = TokenUsage;
export type UsageReservation = {
  settle(usage: ModelUsage): Promise<void>;
  release(): Promise<void>;
};

export function hasReportedUsage({ input, output }: ModelUsage) {
  return (
    Number.isInteger(input) &&
    Number.isInteger(output) &&
    input >= 0 &&
    output >= 0 &&
    input + output > 0
  );
}
type Actor = { userId: string; workspaceId: string; botId?: string };
const microsPerCent = 1_000_000;
const estimate = (usage: ModelUsage, rates: ModelRates) =>
  usage.input * rates.inputCentsPerMillion + usage.output * rates.outputCentsPerMillion;

function periods(now = new Date()) {
  return {
    today: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())),
    month: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
  };
}

async function totals(db: Db | Tx, ownerId: string, workspaceId: string, now: Date) {
  const { today, month } = periods(now);
  const [row] = await db
    .select({
      month: sql<number>`coalesce(sum(${usageLedger.estimatedMicrocents}),0)`.mapWith(Number),
      today:
        sql<number>`coalesce(sum(${usageLedger.estimatedMicrocents}) filter (where ${usageLedger.createdAt} >= ${today.toISOString()}::timestamptz),0)`.mapWith(
          Number,
        ),
      workspaceToday:
        sql<number>`coalesce(sum(${usageLedger.estimatedMicrocents}) filter (where ${usageLedger.createdAt} >= ${today.toISOString()}::timestamptz and ${usageLedger.workspaceId} = ${workspaceId}::uuid),0)`.mapWith(
          Number,
        ),
    })
    .from(usageLedger)
    .where(and(eq(usageLedger.userId, ownerId), gte(usageLedger.createdAt, month)));
  return row ?? { month: 0, today: 0, workspaceToday: 0 };
}

async function limitsAt(db: Db | Tx, actor: Actor, now: Date) {
  const settings = await spendingSettings(db, actor.userId, actor.workspaceId);
  const sum = await totals(db, actor.userId, actor.workspaceId, now);
  return [
    [settings.account.dailySpendLimitCents, sum.today],
    [settings.account.monthlySpendLimitCents, sum.month],
    [settings.workspace.dailySpendLimitCents, sum.workspaceToday],
  ] as const;
}

export async function permitsBackgroundRun(db: Db | Tx, workspaceId: string) {
  const [workspace] = await db
    .select({ userId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!workspace) return false;
  const limits = await limitsAt(db, { userId: workspace.userId, workspaceId }, new Date());
  return !limits.some(([limit, used]) => limit !== null && used >= limit * microsPerCent);
}

export function spendingMeter(db: Db, actor: Actor, source: "byok" | "hosted" = "byok") {
  return async (model: MeteredModel) => {
    const reservation = await db.transaction(async (tx) => {
      // Lock the account so simultaneous Bots and control-plane instances reserve in order.
      await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.id, actor.userId))
        .for("no key update");
      const now = new Date();
      const hosted = source === "hosted" && (await billingEnabled(tx));
      const price = hosted && (await currentModelPrice(tx, model.provider, model.model, now));
      if (hosted && !price) throw new BotRuntimeError("provider_failed");
      const reserved = price
        ? maxTokenCharge(model.maxInput, model.maxOutput, price)
        : model.rates
          ? estimate({ input: model.maxInput, output: model.maxOutput }, model.rates)
          : 0;
      const limits = await limitsAt(tx, actor, now);
      if (
        limits.some(
          ([limit, used]) =>
            limit != null &&
            ((!model.rates && !price) ||
              used >= limit * microsPerCent ||
              used + reserved > limit * microsPerCent),
        )
      )
        throw new BotRuntimeError("spending_limit_reached");
      const id = Bun.randomUUIDv7();
      if (price) {
        try {
          await reserveCredits(
            tx,
            actor.workspaceId,
            id,
            reserved,
            new Date(now.getTime() + reservationTtlMs),
            now,
          );
        } catch (error) {
          if (error instanceof InsufficientCredits)
            throw new BotRuntimeError("spending_limit_reached");
          throw error;
        }
      }
      await tx.insert(usageLedger).values({
        ...actor,
        id,
        provider: model.provider,
        model: model.model,
        billingSource: source,
        estimatedMicrocents: reserved,
        createdAt: now,
      });
      return { id, price, reserved, startedAt: performance.now() };
    });
    const pending = and(eq(usageLedger.id, reservation.id), isNull(usageLedger.settledAt));
    const record = (tx: Tx, outcome: "success" | "failed") =>
      tx.insert(modelOperations).values({
        provider: model.provider,
        model: model.model,
        durationMs: Math.round(performance.now() - reservation.startedAt),
        outcome,
      });
    return {
      async settle(usage) {
        const valid = hasReportedUsage(usage);
        const actual = valid
          ? reservation.price
            ? tokenCharge(usage, reservation.price)
            : model.rates
              ? estimate(usage, model.rates)
              : 0
          : reservation.reserved;
        const charge = reservation.price ? Math.min(actual, reservation.reserved) : actual;
        const now = new Date();
        await db.transaction(async (tx) => {
          if (reservation.price) await lockBillingWorkspace(tx, actor.workspaceId);
          const [row] = await tx
            .update(usageLedger)
            .set({
              ...(valid && {
                inputTokens: usage.input,
                outputTokens: usage.output,
                cacheReadTokens: usage.cacheRead ?? 0,
                cacheWriteTokens: usage.cacheWrite ?? 0,
                reasoningTokens: usage.reasoning ?? 0,
              }),
              estimatedMicrocents: actual,
              settledAt: now,
            })
            .where(pending)
            .returning({ id: usageLedger.id });
          if (row) await record(tx, usage.failed ? "failed" : "success");
          if (row && reservation.price)
            await finishCredits(tx, actor.workspaceId, row.id, charge, now);
        });
      },
      async release() {
        await db.transaction(async (tx) => {
          if (reservation.price) await lockBillingWorkspace(tx, actor.workspaceId);
          const [row] = await tx
            .delete(usageLedger)
            .where(pending)
            .returning({ id: usageLedger.id });
          if (row) await record(tx, "failed");
          if (row && reservation.price) await finishCredits(tx, actor.workspaceId, row.id, 0);
        });
      },
    } satisfies UsageReservation;
  };
}

const reservationTtlMs = 15 * 60_000;

export async function releaseStaleReservations(db: Db, now = new Date()) {
  const cutoff = new Date(now.getTime() - reservationTtlMs);
  const stale = and(
    isNull(usageLedger.settledAt),
    lt(usageLedger.createdAt, cutoff),
    eq(usageLedger.sandboxSeconds, 0),
  );
  const batch = await db
    .select({
      id: usageLedger.id,
      workspaceId: usageLedger.workspaceId,
      billingSource: usageLedger.billingSource,
    })
    .from(usageLedger)
    .where(stale)
    .orderBy(asc(usageLedger.createdAt), asc(usageLedger.id))
    .limit(100);
  for (const usage of batch) {
    await db.transaction(async (tx) => {
      if (usage.billingSource === "hosted") await lockBillingWorkspace(tx, usage.workspaceId);
      const [deleted] = await tx
        .delete(usageLedger)
        .where(and(stale, eq(usageLedger.id, usage.id)))
        .returning();
      if (deleted && usage.billingSource === "hosted")
        await finishCredits(tx, usage.workspaceId, usage.id, 0, now);
    });
  }
}

export async function summarizeUsage(db: Db, userId: string, workspaceId: string) {
  const now = new Date();
  const sum = await totals(db, userId, workspaceId, now);
  const models = await db
    .select({
      botId: usageLedger.botId,
      model: usageLedger.model,
      inputTokens: sql<number>`sum(${usageLedger.inputTokens})`.mapWith(Number),
      outputTokens: sql<number>`sum(${usageLedger.outputTokens})`.mapWith(Number),
      estimatedCents: sql<number>`sum(${usageLedger.estimatedMicrocents}) / 1000000.0`.mapWith(
        Number,
      ),
    })
    .from(usageLedger)
    .where(
      and(
        eq(usageLedger.userId, userId),
        eq(usageLedger.workspaceId, workspaceId),
        gte(usageLedger.createdAt, periods(now).month),
      ),
    )
    .groupBy(usageLedger.botId, usageLedger.model)
    .orderBy(sql`sum(${usageLedger.estimatedMicrocents}) desc`)
    .limit(50);
  return {
    todayCents: sum.today / microsPerCent,
    monthCents: sum.month / microsPerCent,
    workspaceTodayCents: sum.workspaceToday / microsPerCent,
    models,
  };
}

export function toolLoopGuard(maxSteps = 12, maxRepeats = 2) {
  let steps = 0;
  const repeats = new Map<string, number>();
  function canonical(value: unknown, depth = 0): string {
    if (depth >= 16) return "[nested]";
    if (Array.isArray(value))
      return `[${value.map((item) => canonical(item, depth + 1)).join(",")}]`;
    if (value && typeof value === "object")
      return `{${Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item, depth + 1)}`)
        .join(",")}}`;
    return JSON.stringify(value) ?? "null";
  }
  return (name: string, args: unknown): BotLimitCode | undefined => {
    if (++steps > maxSteps) return "loop_limit_reached";
    const normalized = canonical(args).slice(0, 16_384);
    const key = `${name}:${normalized}`;
    const occurrences = (repeats.get(key) ?? 0) + 1;
    repeats.set(key, occurrences);
    if (occurrences > maxRepeats) return "loop_limit_reached";
  };
}
