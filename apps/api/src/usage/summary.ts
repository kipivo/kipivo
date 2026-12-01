import type { UsageDimension, UsagePeriod } from "@kipivo/protocol";
import { and, asc, desc, eq, gt, gte, isNotNull, sql, type SQLWrapper } from "drizzle-orm";
import { requireWorkspaceAccess } from "../access";
import { billingEnabled, monthStart, quotaUsage, workspacePlan } from "../billing/entitlements";
import type { Db } from "@kipivo/db/factory";
import { bots, usageLedger, user } from "@kipivo/db/schema";

const aggregate = (field: SQLWrapper) => sql<number>`coalesce(sum(${field}),0)`.mapWith(Number);
export const usageTotals = {
  input: aggregate(usageLedger.inputTokens),
  output: aggregate(usageLedger.outputTokens),
  cacheRead: aggregate(usageLedger.cacheReadTokens),
  cacheWrite: aggregate(usageLedger.cacheWriteTokens),
  reasoning: aggregate(usageLedger.reasoningTokens),
  sandboxSeconds: aggregate(usageLedger.sandboxSeconds),
  storageBytes: aggregate(usageLedger.storageBytes),
  microcents: aggregate(usageLedger.estimatedMicrocents),
};

export function usageStart(period: UsagePeriod, now = new Date()) {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (period === "day") return day;
  if (period === "month") return monthStart(now);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day;
}

async function usageScope(db: Db, userId: string, workspaceId: string, period: UsagePeriod) {
  const { role } = await requireWorkspaceAccess(db, userId, workspaceId);
  return and(
    eq(usageLedger.workspaceId, workspaceId),
    gte(usageLedger.createdAt, usageStart(period)),
    isNotNull(usageLedger.settledAt),
    role === "member" ? eq(usageLedger.userId, userId) : undefined,
  );
}

export async function summarizeWorkspaceUsage(
  db: Db,
  userId: string,
  workspaceId: string,
  period: UsagePeriod,
  dimension: UsageDimension,
) {
  const scope = await usageScope(db, userId, workspaceId, period);
  const [key, label] = (
    {
      bot: [
        sql<string>`coalesce(${usageLedger.botId}::text, '')`,
        sql<string>`coalesce(${bots.name}, '')`,
      ],
      model: [
        sql<string>`${usageLedger.provider} || '/' || ${usageLedger.model}`,
        sql<string>`${usageLedger.model}`,
      ],
      member: [sql<string>`${usageLedger.userId}::text`, sql<string>`${user.name}`],
    } as const
  )[dimension];
  const date = sql<string>`to_char(${usageLedger.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  const [[totals], trend, rows, enabled] = await Promise.all([
    db.select(usageTotals).from(usageLedger).where(scope),
    db
      .select({ date, ...usageTotals })
      .from(usageLedger)
      .where(scope)
      .groupBy(date)
      .orderBy(asc(date)),
    db
      .select({ key: sql<string>`${key}`, label: sql<string>`${label}`, ...usageTotals })
      .from(usageLedger)
      .leftJoin(bots, eq(usageLedger.botId, bots.id))
      .innerJoin(user, eq(usageLedger.userId, user.id))
      .where(scope)
      .groupBy(key, label)
      .orderBy(desc(usageTotals.microcents), asc(key))
      .limit(100),
    billingEnabled(db),
  ]);
  if (!totals) throw new Error("Usage totals unavailable");
  let quota = null;
  if (enabled) {
    const { plan, subscription } = await workspacePlan(db, workspaceId);
    const used = await quotaUsage(
      db,
      workspaceId,
      (plan.code !== "free" && subscription?.periodStart) || monthStart(),
    );
    quota = {
      bots: { used: used.bots, limit: plan.maxBots },
      runs: { used: used.runs, limit: plan.maxConcurrentRuns },
      sandbox: { used: used.sandboxSeconds, limit: plan.sandboxMinutes * 60 },
    };
  }
  return { totals, trend, rows, quota };
}

export function csvCell(input: string | number | null) {
  let value = String(input ?? "");
  if (typeof input === "string") {
    const first = Array.from(value).find(
      (character) => character.charCodeAt(0) > 32 && character.trim(),
    );
    if (first && "=+-@".includes(first)) value = "'" + value;
  }
  return '"' + value.replaceAll('"', '""') + '"';
}

export async function usageCsv(db: Db, userId: string, workspaceId: string, period: UsagePeriod) {
  const scope = await usageScope(db, userId, workspaceId, period);
  const encoder = new TextEncoder();
  let cursor: string | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          "timestamp,member_id,bot_id,provider,model,billing_source,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,reasoning_tokens,sandbox_seconds,storage_bytes,microcents\r\n",
        ),
      );
    },
    async pull(controller) {
      const page = await db
        .select({
          id: usageLedger.id,
          date: usageLedger.createdAt,
          user: usageLedger.userId,
          bot: usageLedger.botId,
          provider: usageLedger.provider,
          model: usageLedger.model,
          source: usageLedger.billingSource,
          input: usageLedger.inputTokens,
          output: usageLedger.outputTokens,
          cacheRead: usageLedger.cacheReadTokens,
          cacheWrite: usageLedger.cacheWriteTokens,
          reasoning: usageLedger.reasoningTokens,
          sandbox: usageLedger.sandboxSeconds,
          storage: usageLedger.storageBytes,
          cost: usageLedger.estimatedMicrocents,
        })
        .from(usageLedger)
        .where(and(scope, cursor ? gt(usageLedger.id, cursor) : undefined))
        .orderBy(asc(usageLedger.id))
        .limit(128);
      if (!page.length) return controller.close();
      cursor = page.at(-1)?.id;
      controller.enqueue(
        encoder.encode(
          page
            .map(({ id: _id, date, ...rest }) =>
              [date.toISOString(), ...Object.values(rest)].map(csvCell).join(","),
            )
            .join("\r\n") + "\r\n",
        ),
      );
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="kipivo-usage.csv"',
      "Cache-Control": "private, no-store",
    },
  });
}
