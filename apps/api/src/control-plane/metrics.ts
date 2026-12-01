import { createHash, timingSafeEqual } from "node:crypto";
import { count, eq } from "drizzle-orm";
import type { Hono } from "hono";
import { routePath } from "hono/route";
import type { Db } from "@kipivo/db/factory";
import { runners, runs, webhookDeliveries, webhookTriggers } from "@kipivo/db/schema";
import type { RunnerGateway } from "../runners/runner-gateway";

const digest = (value: string) => createHash("sha256").update(value).digest();
const buckets = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
type RequestStats = { count: number; duration: number; distribution: number[] };

export function createMetrics(token?: string) {
  let sse = 0;
  let pushFailures = 0;
  const requests = new Map<string, Map<number, RequestStats>>();
  const expected = token ? digest(`Bearer ${token}`) : undefined;
  const limits = new Map<string, { hour: number; count: number }>();
  return {
    rateLimitHotspots() {
      const hour = Math.floor(Date.now() / 3_600_000);
      return [...limits]
        .filter(([, value]) => value.hour === hour)
        .map(([route, value]) => ({ route, limited: value.count }))
        .sort((a, b) => b.limited - a.limited)
        .slice(0, 20);
    },
    pushFailure() {
      if (expected) pushFailures++;
    },
    openSse() {
      if (expected) sse++;
      return () => {
        if (expected) sse--;
      };
    },
    mount(app: Hono, db: Db, gateway: RunnerGateway) {
      app.use("*", async (context, next) => {
        const start = performance.now();
        await next();
        // Use registered Hono route templates. Unmatched paths are a single bucket.
        const path = routePath(context, -1);
        const route = !path || path === "*" || context.res.status === 404 ? "(unmatched)" : path;
        if (context.res.status === 429) {
          const hour = Math.floor(Date.now() / 3_600_000);
          const prior = limits.get(route);
          limits.set(route, { hour, count: prior?.hour === hour ? prior.count + 1 : 1 });
        }
        if (!expected) return;
        const statuses = requests.get(route) ?? new Map<number, RequestStats>();
        requests.set(route, statuses);
        const entry = statuses.get(context.res.status) ?? {
          count: 0,
          duration: 0,
          distribution: buckets.map(() => 0),
        };
        statuses.set(context.res.status, entry);
        const elapsed = (performance.now() - start) / 1000;
        entry.count++;
        entry.duration += elapsed;
        for (const [index, limit] of buckets.entries())
          if (elapsed <= limit) entry.distribution[index]!++;
      });
      app.get("/metrics", async (context) => {
        context.header("Cache-Control", "no-store");
        if (!expected) return context.notFound();
        if (!timingSafeEqual(digest(context.req.header("Authorization") ?? ""), expected)) {
          context.header("WWW-Authenticate", "Bearer");
          return context.text("Unauthorized", 401);
        }
        const [runnerRows, runCounts, webhookCounts] = await Promise.all([
          db.select({ id: runners.id, kind: runners.kind }).from(runners),
          db.select({ status: runs.status, total: count() }).from(runs).groupBy(runs.status),
          db
            .select({
              provider: webhookTriggers.provider,
              status: webhookDeliveries.status,
              total: count(),
            })
            .from(webhookDeliveries)
            .innerJoin(webhookTriggers, eq(webhookTriggers.id, webhookDeliveries.triggerId))
            .groupBy(webhookTriggers.provider, webhookDeliveries.status),
        ]);
        const online = { local: 0, sandbox: 0 };
        for (let offset = 0; offset < runnerRows.length; offset += 100) {
          await Promise.all(
            runnerRows.slice(offset, offset + 100).map(async ({ id, kind }) => {
              if (await gateway.isOnline(id)) online[kind]++;
            }),
          );
        }
        const totals: string[] = [];
        const histograms: string[] = [];
        for (const [route, statuses] of requests)
          for (const [status, entry] of statuses) {
            const labels = `route=${JSON.stringify(route)},status="${status}"`;
            totals.push(`kipivo_http_requests_total{${labels}} ${entry.count}`);
            for (const [index, limit] of buckets.entries())
              histograms.push(
                `kipivo_http_request_duration_seconds_bucket{${labels},le="${limit}"} ${entry.distribution[index]}`,
              );
            histograms.push(
              `kipivo_http_request_duration_seconds_bucket{${labels},le="+Inf"} ${entry.count}`,
              `kipivo_http_request_duration_seconds_count{${labels}} ${entry.count}`,
              `kipivo_http_request_duration_seconds_sum{${labels}} ${entry.duration}`,
            );
          }
        return context.text(
          [
            "# TYPE kipivo_http_requests_total counter",
            ...totals,
            "# TYPE kipivo_http_request_duration_seconds histogram",
            ...histograms,
            "# TYPE kipivo_runners_online gauge",
            ...Object.entries(online).map(
              ([kind, value]) => `kipivo_runners_online{kind="${kind}"} ${value}`,
            ),
            "# TYPE kipivo_runs_by_status gauge",
            ...runCounts.map(
              ({ status, total }) => `kipivo_runs_by_status{status="${status}"} ${total}`,
            ),
            "# TYPE kipivo_sse_connections_active gauge",
            `kipivo_sse_connections_active ${sse}`,
            "# TYPE kipivo_push_failures_total counter",
            `kipivo_push_failures_total ${pushFailures}`,
            "# TYPE kipivo_webhook_deliveries_total gauge",
            ...webhookCounts.map(
              ({ provider, status, total }) =>
                `kipivo_webhook_deliveries_total{provider="${provider}",status="${status}"} ${total}`,
            ),
            "",
          ].join("\n"),
          200,
          { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" },
        );
      });
    },
  };
}
