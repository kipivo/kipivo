import type { RedisClient } from "bun";
import { log } from "../observability";
import { quietRoutineMarker } from "../routines/routine-report";

type NotificationDisposition = "deliver_now" | "in_app_only" | "deferred" | "silent";
type GateReason =
  | "no_change"
  | "urgent"
  | "quiet_hours"
  | "duplicate_cooldown"
  | "hourly_budget_exceeded"
  | "gate_fallback"
  | "eligible";

type GateInput = {
  kind: string;
  urgent?: boolean;
  quiet?: boolean;
  workspaceId: string;
  dedupeScope?: string;
  content?: string;
  now?: Date;
  redis?: Pick<RedisClient, "send">;
  database?: string;
  cooldownSeconds?: number;
  hourlyPushCap?: number;
} & ({ silent: true; userId?: string } | { silent?: false; userId: string });

const incrementCap = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('EXPIRE', KEYS[1], 7200) end
  return count`;

export function normalizeDigest(text: string) {
  const normalized = text.normalize("NFC").replace(/\s+/g, " ").trim();
  const content = normalized.startsWith(quietRoutineMarker)
    ? normalized.slice(quietRoutineMarker.length).trimStart()
    : normalized;
  return new Bun.CryptoHasher("sha256").update(content).digest("hex");
}

export async function evaluateNotificationGate({
  kind,
  silent,
  urgent,
  quiet,
  userId,
  workspaceId,
  dedupeScope,
  content,
  now = new Date(),
  redis,
  database = "default",
  cooldownSeconds = 6 * 3_600,
  hourlyPushCap = 10,
}: GateInput): Promise<{ disposition: NotificationDisposition; reason: GateReason }> {
  if (silent) return { disposition: "silent", reason: "no_change" };
  if (urgent) return { disposition: "deliver_now", reason: "urgent" };
  if (quiet) return { disposition: "deferred", reason: "quiet_hours" };

  try {
    if (redis && dedupeScope && content?.trim()) {
      const key = `kipivo:notify:dedupe:${database}:${userId}:${dedupeScope}:${normalizeDigest(content)}`;
      if ((await redis.send("SET", [key, "1", "NX", "EX", String(cooldownSeconds)])) !== "OK")
        return { disposition: "in_app_only", reason: "duplicate_cooldown" };
    }
    if (redis) {
      const key = `kipivo:notify:cap:${database}:${userId}:${now.toISOString().slice(0, 13)}`;
      const count = Number(await redis.send("EVAL", [incrementCap, "1", key]));
      if (count > hourlyPushCap)
        return { disposition: "in_app_only", reason: "hourly_budget_exceeded" };
    }
  } catch {
    log("warn", "notification_gate_redis_failed", { workspace_id: workspaceId, kind });
    return { disposition: "deliver_now", reason: "gate_fallback" };
  }
  return { disposition: "deliver_now", reason: "eligible" };
}
