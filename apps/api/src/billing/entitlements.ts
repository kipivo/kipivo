import { ORPCError } from "@orpc/server";
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db, Tx } from "@kipivo/db/factory";
import {
  billingConfiguration,
  billingPlans,
  bots,
  projects,
  runs,
  subscriptions,
  tasks,
  usageLedger,
} from "@kipivo/db/schema";
import { lockBillingWorkspace } from "./credits";

const natural = z.number().int().min(0).max(2_147_483_647);
export const planQuotas = z.strictObject({
  maxBots: natural,
  maxConcurrentRuns: natural,
  monthlyMicrocents: z.number().int().nonnegative(),
  maxFileBytes: z.number().int().nonnegative(),
  sandboxMinutes: natural,
  retentionDays: z.number().int().min(1).max(36_500),
});
export const planCatalog = z.strictObject({ free: planQuotas, pro: planQuotas, team: planQuotas });
export type PlanCatalog = z.infer<typeof planCatalog>;

export async function configureEntitlements(db: Db, plans?: PlanCatalog) {
  await db.transaction(async (tx) => {
    if (!plans) {
      await tx.delete(billingConfiguration);
      return;
    }
    for (const code of ["free", "pro", "team"] as const) {
      await tx
        .insert(billingPlans)
        .values({ code, ...plans[code] })
        .onConflictDoUpdate({ target: billingPlans.code, set: plans[code] });
    }
    await tx.insert(billingConfiguration).values({ enabled: true }).onConflictDoNothing();
  });
}

export async function billingEnabled(db: Db | Tx) {
  const [configuration] = await db.select().from(billingConfiguration).limit(1);
  return configuration?.enabled === true;
}

export async function workspacePlan(db: Db | Tx, workspaceId: string, now = new Date()) {
  const [subscription] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.workspaceId, workspaceId));
  const paid =
    subscription?.status === "active" && subscription.periodEnd && subscription.periodEnd > now;
  const grace =
    subscription?.status === "past_due" &&
    subscription.graceEndsAt &&
    subscription.graceEndsAt > now;
  const code = paid || grace ? subscription.code : "free";
  const [plan] = await db.select().from(billingPlans).where(eq(billingPlans.code, code));
  if (!plan) throw new Error("Billing plan unavailable");
  return { plan, subscription };
}

const liveRuns = ["queued", "dispatching", "running", "cancelling"] as const;

export async function quotaUsage(db: Db | Tx, workspaceId: string, periodStart: Date) {
  const [[botUsage], [runUsage], [sandboxUsage]] = await Promise.all([
    db
      .select({ value: count() })
      .from(bots)
      .where(and(eq(bots.workspaceId, workspaceId), isNull(bots.deletedAt))),
    db
      .select({ value: count() })
      .from(runs)
      .innerJoin(tasks, eq(runs.taskId, tasks.id))
      .innerJoin(projects, eq(tasks.projectId, projects.id))
      .where(and(eq(projects.workspaceId, workspaceId), inArray(runs.status, liveRuns))),
    db
      .select({
        value: sql<number>`coalesce(sum(${usageLedger.sandboxSeconds}), 0)`.mapWith(Number),
      })
      .from(usageLedger)
      .where(
        and(
          eq(usageLedger.workspaceId, workspaceId),
          sql`${usageLedger.createdAt} >= ${periodStart.toISOString()}::timestamptz`,
        ),
      ),
  ]);
  return {
    bots: botUsage?.value ?? 0,
    runs: runUsage?.value ?? 0,
    sandboxSeconds: sandboxUsage?.value ?? 0,
  };
}

export function monthStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

type Feature = "bot" | "run" | "sandbox" | "upload";

export async function checkEntitlement(
  db: Db | Tx,
  workspaceId: string,
  feature: Feature,
  amount = 1,
  enabled?: boolean,
) {
  if (!(enabled ?? (await billingEnabled(db)))) return;
  if (feature !== "upload" && "rollback" in db) await lockBillingWorkspace(db, workspaceId);
  const now = new Date();
  const { plan, subscription } = await workspacePlan(db, workspaceId, now);
  if (feature === "upload") {
    if (amount > plan.maxFileBytes) throw new ORPCError("PAYLOAD_TOO_LARGE");
    return plan;
  }
  const usage = await quotaUsage(
    db,
    workspaceId,
    subscription?.periodStart && plan.code !== "free" ? subscription.periodStart : monthStart(now),
  );
  const [used, limit] = (
    {
      bot: [usage.bots, plan.maxBots],
      run: [usage.runs, plan.maxConcurrentRuns],
      sandbox: [usage.sandboxSeconds, plan.sandboxMinutes * 60],
    } as const
  )[feature];
  if (used + amount > limit)
    throw new ORPCError("BILLING_QUOTA_EXCEEDED", { status: 409, data: { feature } });
  return plan;
}

export async function checkRunEntitlement(tx: Tx, taskId: string) {
  if (!(await billingEnabled(tx))) return;
  const [scope] = await tx
    .select({ workspaceId: projects.workspaceId })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(eq(tasks.id, taskId));
  if (scope) await checkEntitlement(tx, scope.workspaceId, "run", 1, true);
}
