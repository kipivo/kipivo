import type { BotLimitCode } from "@kipivo/protocol";
import { and, asc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Db, Tx } from "../db";
import { usageLedger, user, workspaces } from "../db/schema";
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
type ModelUsage = { input: number; output: number };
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

export function spendingMeter(db: Db, actor: Actor) {
  return async (model: MeteredModel) => {
    const reserved = model.rates
      ? estimate({ input: model.maxInput, output: model.maxOutput }, model.rates)
      : 0;
    const id = await db.transaction(async (tx) => {
      // Lock the account so simultaneous Bots and control-plane instances reserve in order.
      await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.id, actor.userId))
        .for("no key update");
      const now = new Date();
      const limits = await limitsAt(tx, actor, now);
      if (
        limits.some(
          ([limit, used]) =>
            limit != null &&
            (!model.rates ||
              used >= limit * microsPerCent ||
              used + reserved > limit * microsPerCent),
        )
      )
        throw new BotRuntimeError("spending_limit_reached");
      const [row] = await tx
        .insert(usageLedger)
        .values({
          ...actor,
          provider: model.provider,
          model: model.model,
          estimatedMicrocents: reserved,
          createdAt: now,
        })
        .returning({ id: usageLedger.id });
      if (!row) throw new Error("Could not reserve model usage");
      return row.id;
    });
    const pending = and(eq(usageLedger.id, id), isNull(usageLedger.settledAt));
    return {
      async settle(usage) {
        // An otherwise successful response may omit usage. Keep the reserved cost in that case.
        const reported = hasReportedUsage(usage)
          ? {
              inputTokens: usage.input,
              outputTokens: usage.output,
              estimatedMicrocents: model.rates ? estimate(usage, model.rates) : 0,
            }
          : {};
        await db
          .update(usageLedger)
          .set({ ...reported, settledAt: new Date() })
          .where(pending);
      },
      async release() {
        await db.delete(usageLedger).where(pending);
      },
    } satisfies UsageReservation;
  };
}

export async function releaseStaleReservations(db: Db, now = new Date()) {
  // The runtime caps an entire turn at two minutes. Allow extra time for completion and retries.
  const cutoff = new Date(now.getTime() - 15 * 60_000);
  const stale = and(isNull(usageLedger.settledAt), lt(usageLedger.createdAt, cutoff));
  const batch = db
    .select({ id: usageLedger.id })
    .from(usageLedger)
    .where(stale)
    .orderBy(asc(usageLedger.createdAt), asc(usageLedger.id))
    .limit(100);
  await db.delete(usageLedger).where(and(stale, inArray(usageLedger.id, batch)));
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
