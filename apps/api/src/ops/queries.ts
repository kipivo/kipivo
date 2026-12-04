import { and, desc, eq, gte, ilike, lte, or, sql } from "drizzle-orm";
import type { Db } from "@kipivo/db/factory";
import {
  creditReservations,
  modelOperations,
  opsAuditLogs,
  projects,
  runners,
  runs,
  session,
  tasks,
  usageLedger,
  user,
  webhookDeliveries,
  workspaceMembers,
  workspaces,
} from "@kipivo/db/schema";
import { availableCredits } from "../billing/credits";
import { billingEnabled, monthStart, workspacePlan } from "../billing/entitlements";
import type { RunnerGateway } from "../runners/runner-gateway";
import { usageTotals } from "../usage/summary";

export async function lookupAccounts(db: Db, gateway: RunnerGateway, search: string) {
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(search);
  const enabled = await billingEnabled(db);
  const matches = await db
    .select({
      id: user.id,
      email: user.email,
      createdAt: user.createdAt,
      frozenAt: user.frozenAt,
      workspaceId: workspaces.id,
      lastActiveAt:
        sql<Date | null>`(SELECT max(${session.updatedAt}) FROM ${session} WHERE ${session.userId} = ${user.id})`.mapWith(
          (value: Date | string | null) => (typeof value === "string" ? new Date(value) : value),
        ),
    })
    .from(workspaces)
    .innerJoin(workspaceMembers, eq(workspaceMembers.workspaceId, workspaces.id))
    .innerJoin(user, eq(user.id, workspaceMembers.userId))
    .where(
      uuid
        ? or(eq(workspaces.id, search), eq(user.id, search))
        : eq(sql`lower(${user.email})`, search.toLowerCase()),
    )
    .orderBy(user.id, workspaces.id)
    .limit(50);
  const cutoff = new Date(Date.now() - 7 * 86400_000);
  return Promise.all(
    matches.map(async (row) => {
      const [enrolled, [outcomes], credits, plan] = await Promise.all([
        db.select({ id: runners.id }).from(runners).where(eq(runners.workspaceId, row.workspaceId)),
        db
          .select({
            total: sql<number>`count(*)`.mapWith(Number),
            failed: sql<number>`count(*) filter(where ${runs.status} = 'failed')`.mapWith(Number),
          })
          .from(runs)
          .innerJoin(tasks, eq(runs.taskId, tasks.id))
          .innerJoin(projects, eq(tasks.projectId, projects.id))
          .where(and(eq(projects.workspaceId, row.workspaceId), gte(runs.finishedAt, cutoff))),
        availableCredits(db, row.workspaceId),
        enabled ? workspacePlan(db, row.workspaceId) : undefined,
      ]);
      const online = (await Promise.all(enrolled.map(({ id }) => gateway.isOnline(id)))).filter(
        Boolean,
      ).length;
      return {
        ...row,
        online,
        plan: plan?.plan.code ?? null,
        credits: credits.available,
        failed: outcomes?.failed ?? 0,
        completed: outcomes?.total ?? 0,
      };
    }),
  );
}

export function listOpsAudit(
  db: Db,
  filter: { actor?: string; target?: string; from?: Date; to?: Date },
) {
  return db
    .select()
    .from(opsAuditLogs)
    .where(
      and(
        filter.actor
          ? ilike(opsAuditLogs.actorEmail, filter.actor.replace(/[\\%_]/g, "\\$&"))
          : undefined,
        filter.target ? eq(opsAuditLogs.targetId, filter.target) : undefined,
        filter.from ? gte(opsAuditLogs.createdAt, filter.from) : undefined,
        filter.to ? lte(opsAuditLogs.createdAt, filter.to) : undefined,
      ),
    )
    .orderBy(desc(opsAuditLogs.createdAt), desc(opsAuditLogs.id))
    .limit(100);
}

export async function opsOverview(
  db: Db,
  gateway: RunnerGateway,
  http: { route: string; limited: number }[],
) {
  const now = new Date();
  const month = monthStart(now);
  const today = new Date(now.toISOString().slice(0, 10) + "T00:00:00Z");
  const [[daily], [monthly], [hosted], [charged], registered, models, [webhooks]] =
    await Promise.all([
      db.select(usageTotals).from(usageLedger).where(gte(usageLedger.createdAt, today)),
      db.select(usageTotals).from(usageLedger).where(gte(usageLedger.createdAt, month)),
      db
        .select({ cost: usageTotals.microcents })
        .from(usageLedger)
        .where(and(gte(usageLedger.createdAt, month), eq(usageLedger.billingSource, "hosted"))),
      db
        .select({
          total: sql<number>`coalesce(sum(${creditReservations.charged}),0)`.mapWith(Number),
        })
        .from(creditReservations)
        .where(gte(creditReservations.finishedAt, month)),
      db.select({ id: runners.id, kind: runners.kind }).from(runners),
      db
        .select({
          provider: modelOperations.provider,
          model: modelOperations.model,
          count: sql<number>`count(*)`.mapWith(Number),
          failed: sql<number>`count(*) filter(where ${modelOperations.outcome} = 'failed')`.mapWith(
            Number,
          ),
          p95: sql<number>`coalesce(percentile_cont(0.95) within group(order by ${modelOperations.durationMs}),0)`.mapWith(
            Number,
          ),
        })
        .from(modelOperations)
        .where(gte(modelOperations.createdAt, today))
        .groupBy(modelOperations.provider, modelOperations.model)
        .orderBy(sql`count(*) desc`)
        .limit(50),
      db
        .select({
          failed:
            sql<number>`count(*) filter(where ${webhookDeliveries.status}::text = 'failed')`.mapWith(
              Number,
            ),
        })
        .from(webhookDeliveries)
        .where(gte(webhookDeliveries.receivedAt, today)),
    ]);
  const online = { local: 0, sandbox: 0 };
  for (let offset = 0; offset < registered.length; offset += 100) {
    await Promise.all(
      registered.slice(offset, offset + 100).map(async ({ id, kind }) => {
        if (await gateway.isOnline(id)) online[kind]++;
      }),
    );
  }
  return {
    daily,
    monthly,
    charged: charged?.total ?? 0,
    hosted: hosted?.cost ?? 0,
    online,
    models,
    rateLimits: http,
    webhookFailures: webhooks?.failed ?? 0,
  };
}
