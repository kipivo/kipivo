import { index, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { id, time } from "./columns";

export const opsAuditLogs = pgTable(
  "ops_audit_logs",
  {
    id: id(),
    actorUserId: uuid("actor_user_id").notNull(),
    actorEmail: text("actor_email").notNull(),
    action: text("action").notNull(),
    targetKind: text("target_kind").notNull(),
    targetId: uuid("target_id").notNull(),
    reason: text("reason").notNull(),
    metadata: jsonb("metadata").$type<{ runnerIds?: string[]; microcents?: number }>().notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("ops_audit_actor_idx").on(table.actorUserId, table.createdAt),
    index("ops_audit_target_idx").on(table.targetId, table.createdAt),
    index("ops_audit_time_idx").on(table.createdAt),
  ],
);

export const frozenSessions = pgTable(
  "frozen_sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    expiresAt: time("expires_at").notNull(),
  },
  (table) => [index("frozen_sessions_expiry_idx").on(table.expiresAt)],
);

export const modelOperations = pgTable(
  "model_operations",
  {
    id: id(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    durationMs: integer("duration_ms").notNull(),
    outcome: text("outcome", { enum: ["success", "failed"] }).notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [index("model_operations_recent_idx").on(table.createdAt)],
);

export const sloAlertCooldowns = pgTable("slo_alert_cooldowns", {
  key: text("key").primaryKey(),
  expiresAt: time("expires_at").notNull(),
});
