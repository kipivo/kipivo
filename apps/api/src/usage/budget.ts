import { and, eq, gte, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Db } from "@kipivo/db/factory";
import {
  creditBuckets,
  subscriptions,
  usageLedger,
  user,
  userPreferences,
  workspaceOverrides,
  workspaces,
} from "@kipivo/db/schema";
import { availableCredits } from "../billing/credits";
import { billingEnabled, monthStart } from "../billing/entitlements";
import type { createThresholdPush } from "../push";
import { usageStart } from "./summary";

export async function checkUsageBudgets(
  db: Db,
  notify: ReturnType<typeof createThresholdPush>,
  now = new Date(),
) {
  const day = usageStart("day", now);
  const month = monthStart(now);
  const [[...actors], [...spaces]] = await Promise.all([
    db
      .select({
        userId: userPreferences.userId,
        workspaceId: workspaces.id,
        daily: userPreferences.dailySpendLimitCents,
        monthly: userPreferences.monthlySpendLimitCents,
        dayUsed:
          sql<number>`coalesce(sum(${usageLedger.estimatedMicrocents}) filter (where ${usageLedger.createdAt} >= ${day}),0)`.mapWith(
            Number,
          ),
        monthUsed: sql<number>`coalesce(sum(${usageLedger.estimatedMicrocents}),0)`.mapWith(Number),
      })
      .from(userPreferences)
      .innerJoin(user, and(eq(user.id, userPreferences.userId), isNull(user.frozenAt)))
      .innerJoin(
        workspaces,
        and(eq(workspaces.ownerId, userPreferences.userId), eq(workspaces.isPersonal, true)),
      )
      .innerJoin(usageLedger, eq(usageLedger.userId, userPreferences.userId))
      .where(
        and(
          gte(usageLedger.createdAt, month),
          isNotNull(usageLedger.settledAt),
          or(
            isNotNull(userPreferences.dailySpendLimitCents),
            isNotNull(userPreferences.monthlySpendLimitCents),
          ),
        ),
      )
      .groupBy(
        userPreferences.userId,
        workspaces.id,
        userPreferences.dailySpendLimitCents,
        userPreferences.monthlySpendLimitCents,
      ),
    db
      .select({
        workspaceId: workspaces.id,
        userId: workspaces.ownerId,
        daily: workspaceOverrides.dailySpendLimitCents,
        dayUsed: sql<number>`sum(${usageLedger.estimatedMicrocents})`.mapWith(Number),
      })
      .from(workspaceOverrides)
      .innerJoin(workspaces, eq(workspaces.id, workspaceOverrides.workspaceId))
      .innerJoin(user, and(eq(user.id, workspaces.ownerId), isNull(user.frozenAt)))
      .innerJoin(usageLedger, eq(usageLedger.workspaceId, workspaces.id))
      .where(
        and(
          gte(usageLedger.createdAt, day),
          isNotNull(usageLedger.settledAt),
          isNotNull(workspaceOverrides.dailySpendLimitCents),
        ),
      )
      .groupBy(workspaces.id, workspaceOverrides.dailySpendLimitCents),
  ]);

  async function thresholds(
    target: { userId: string; workspaceId: string },
    dimension: string,
    start: Date,
    used: number,
    maximum: number,
  ) {
    if (maximum <= 0) return;
    for (const threshold of [80, 100] as const) {
      if (used / maximum >= threshold / 100) {
        await notify({
          userId: target.userId,
          workspaceId: target.workspaceId,
          threshold,
          eventKey: `budget:${dimension}:${start.toISOString()}:${threshold}`,
        });
      }
    }
  }
  for (const actor of actors) {
    await thresholds(actor, "account-day", day, actor.dayUsed, (actor.daily ?? 0) * 1_000_000);
    await thresholds(
      actor,
      "account-month",
      month,
      actor.monthUsed,
      (actor.monthly ?? 0) * 1_000_000,
    );
  }
  for (const space of spaces) {
    await thresholds(space, "workspace-day", day, space.dayUsed, (space.daily ?? 0) * 1_000_000);
  }
  if (!(await billingEnabled(db))) return;
  const balances = await db
    .select({
      workspaceId: workspaces.id,
      userId: workspaces.ownerId,
      periodStart: subscriptions.periodStart,
      maximum: sql<number>`sum(${creditBuckets.granted} - ${creditBuckets.refunded})`.mapWith(
        Number,
      ),
    })
    .from(creditBuckets)
    .innerJoin(workspaces, eq(workspaces.id, creditBuckets.workspaceId))
    .leftJoin(
      subscriptions,
      and(
        eq(subscriptions.workspaceId, workspaces.id),
        eq(subscriptions.status, "active"),
        sql`${subscriptions.periodEnd} > ${now}`,
      ),
    )
    .innerJoin(user, and(eq(user.id, workspaces.ownerId), isNull(user.frozenAt)))
    .where(
      and(
        sql`${creditBuckets.startsAt} <= ${now}`,
        or(isNull(creditBuckets.expiresAt), sql`${creditBuckets.expiresAt} > ${now}`),
      ),
    )
    .groupBy(workspaces.id, subscriptions.periodStart);
  for (const balance of balances) {
    const { available } = await availableCredits(db, balance.workspaceId, now);
    await thresholds(
      balance,
      "credits",
      balance.periodStart ?? month,
      balance.maximum - available,
      balance.maximum,
    );
  }
}
