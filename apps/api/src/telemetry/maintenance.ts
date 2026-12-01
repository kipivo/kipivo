import { desc, gte, lte, sql } from "drizzle-orm";
import type { Db } from "@kipivo/db/factory";
import { frozenSessions, modelOperations } from "@kipivo/db/schema";
import { log } from "../observability";
import { purgeExpiredPromptLinks } from "../prompt-links";
import type { Realtime } from "../realtime";
import type { createThresholdPush } from "../push";
import { checkUsageBudgets } from "../usage/budget";
import type { Telemetry } from "./transport";

const minute = 60_000;
const cooldown = 15 * minute;
const settled = async (work: () => Promise<unknown>) => {
  try {
    await work();
    return true;
  } catch {
    return false;
  }
};

export function alertDelivery(
  telemetry: Pick<Telemetry, "alert">,
  claim: (code: string) => Promise<boolean>,
) {
  return async (checks: Record<string, boolean>) => {
    for (const [code, active] of Object.entries(checks)) {
      if (active && (await claim(code)))
        await telemetry.alert(code).catch(() => log("warn", "slo_alert_delivery_failed"));
    }
  };
}

export function startUsageMaintenance(
  db: Db,
  realtime: Realtime,
  name: string,
  telemetry: Telemetry,
  notify: ReturnType<typeof createThresholdPush>,
) {
  let pending: Promise<void> | undefined;
  const fallback = new Map<string, number>();
  async function tick() {
    const now = new Date();
    const [postgres, redis] = await Promise.all([
      settled(() => db.execute(sql`select 1`)),
      settled(() => realtime.redis.send("PING", [])),
    ]);
    const counters = telemetry.takeCounters();
    const prefix = `kipivo:ops:${name}`;
    if (
      redis &&
      (await realtime.redis.send("SET", [prefix + ":budget", "1", "NX", "PX", String(minute)])) ===
        "OK"
    ) {
      await purgeExpiredPromptLinks(db, now).catch(() => log("warn", "prompt_link_cleanup_failed"));
      await checkUsageBudgets(db, notify, now).catch(() => log("warn", "usage_budget_scan_failed"));
      await db
        .delete(frozenSessions)
        .where(lte(frozenSessions.expiresAt, now))
        .catch(() => {});
      await db
        .delete(modelOperations)
        .where(lte(modelOperations.createdAt, new Date(now.getTime() - 30 * 86_400_000)))
        .catch(() => {});
    }
    if (!telemetry.alertsEnabled) return;
    const model = postgres
      ? await db
          .select({ outcome: modelOperations.outcome })
          .from(modelOperations)
          .where(gte(modelOperations.createdAt, new Date(now.getTime() - 5 * minute)))
          .orderBy(desc(modelOperations.createdAt), desc(modelOperations.id))
          .limit(5)
      : [];
    const checks = {
      postgres: !postgres,
      redis: !redis,
      http_5xx: counters.requests >= 20 && counters.errors / counters.requests >= 0.1,
      model_failures: model.length === 5 && model.every(({ outcome }) => outcome === "failed"),
      push_failures: counters.pushes >= 10,
    };
    const deliver = alertDelivery(telemetry, async (code) => {
      const key = `${prefix}:slo:${code}`;
      if (redis)
        return (
          (await realtime.redis.send("SET", [key, "1", "NX", "PX", String(cooldown)])) === "OK"
        );
      if (postgres) {
        const until = new Date(now.getTime() + cooldown);
        const [claim] = await db.execute<{ key: string }>(sql`
          insert into slo_alert_cooldowns (key, expires_at) values (${key}, ${until.toISOString()}::timestamptz)
          on conflict (key) do update set expires_at = excluded.expires_at
          where slo_alert_cooldowns.expires_at <= now() returning key
        `);
        return !!claim;
      }
      if (now.getTime() - (fallback.get(code) ?? 0) < cooldown) return false;
      fallback.set(code, now.getTime());
      return true;
    });
    await deliver(checks);
  }
  const timer = setInterval(() => {
    pending ??= tick()
      .catch(() => log("warn", "usage_maintenance_failed"))
      .finally(() => {
        pending = undefined;
      });
  }, minute);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await pending;
  };
}
