import type { RedisClient } from "bun";
import { isIP } from "node:net";
import { createHash } from "node:crypto";

const consume = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {n, redis.call('PTTL', KEYS[1])}`;

export type RateLimits = { windowMs?: number; auth?: number; files?: number; rpc?: number };
export type RateLimiter = ReturnType<typeof rateLimiter>;

export function rateLimiter(redis: RedisClient, database: string, options: RateLimits = {}) {
  async function count(bucket: string, identifier: string, windowMs: number) {
    const key = createHash("sha256").update(identifier).digest("hex");
    const result = await redis.send("EVAL", [
      consume,
      "1",
      `kipivo:${database}:limit:${bucket}:${key}`,
      String(windowMs),
    ]);
    const [requests, ttl] = result as [number, number];
    return { requests, retryAfter: Math.max(1, Math.ceil(ttl / 1000)) };
  }
  return {
    async check(bucket: "auth" | "files" | "rpc", identifier: string) {
      const limits = { auth: 10, files: 30, rpc: 120 };
      const max = options[bucket] ?? limits[bucket];
      if (max === 0) return undefined;
      const { requests, retryAfter } = await count(bucket, identifier, options.windowMs ?? 60_000);
      return requests > max ? retryAfter : undefined;
    },
    secondaryStorage: {
      // PostgreSQL remains authoritative for sessions and single-use verification records.
      get: async () => null,
      getAndDelete: async () => null,
      set: async () => {},
      delete: async () => {},
      increment: async (key: string, ttl: number) =>
        (await count("better-auth", key, ttl * 1000)).requests,
    },
  };
}

export function clientAddress(request: Request, peer: string | undefined, trustProxy: boolean) {
  const forwarded = trustProxy ? request.headers.get("x-kipivo-proxy-client-ip")?.trim() : null;
  return forwarded && isIP(forwarded) ? forwarded : (peer ?? "unknown");
}

export function limitResponse(retryAfter: number) {
  return Response.json(
    { error: "TOO_MANY_REQUESTS" },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfter),
        "X-Retry-After": String(retryAfter),
        "Cache-Control": "no-store",
      },
    },
  );
}

export const limitedAuthPaths = new Set([
  "sign-in/email",
  "sign-up/email",
  "change-password",
  "request-password-reset",
  "reset-password",
  "two-factor/verify-totp",
  "two-factor/verify-backup-code",
  "passkey/verify-authentication",
]);

// oRPC uses POST for reads too. Keep polling outside the write quota.
export const rpcReads = new Set([
  "billing/overview",
  "usage/summary",
  "account/security",
  "account/listSessions",
  "workspaces/list",
  "search/query",
  "notifications/list",
  "notifications/quietHours",
  "snippets/list",
  "bots/template",
  "bots/runtimeOptions",
  "bots/list",
  "bots/get",
  "bots/activity",
  "messages/list",
  "messages/turn",
  "approvals/listRun",
  "approvals/list",
  "approvals/listWorkspace",
  "approvals/get",
  "approvalRules/list",
  "routines/list",
  "memories/list",
  "settings/get",
  "settings/listCredentials",
  "settings/usage",
  "files/list",
  "webhooks/list",
  "webhooks/deliveries",
  "mcp/list",
  "mcp/capabilities",
  "skills/list",
  "sandbox/list",
  "sandbox/observe",
  "channels/list",
  "channels/providers",
  "runners/list",
  "projects/list",
  "projects/get",
  "projects/listPathRules",
  "projects/resolvePromptLink",
  "binding/list",
  "tasks/list",
  "runs/list",
  "runs/listWorkspace",
  "runs/get",
  "runs/listArtifacts",
  "listEvents",
]);
