import {
  webhookDeliveryStatus,
  webhookProvider,
  type webhookFilter,
  type issueSettings,
} from "@kipivo/protocol";
import {
  boolean,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { z } from "zod";
import { bots } from "./bots";
import { id, time } from "./columns";
import { projects, workspaces } from "./inventory";
import { runs } from "./runs";

export const webhookProviderEnum = pgEnum("webhook_provider", webhookProvider.enum);
export const webhookDeliveryStatusEnum = pgEnum(
  "webhook_delivery_status",
  webhookDeliveryStatus.enum,
);

export const webhookTriggers = pgTable(
  "webhook_triggers",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    provider: webhookProviderEnum("provider").notNull(),
    encryptedSecret: text("encrypted_secret").notNull(),
    secretHint: text("secret_hint").notNull(),
    issueProjectId: uuid("issue_project_id").references(() => projects.id, { onDelete: "cascade" }),
    issues: jsonb("issue_settings").$type<z.infer<typeof issueSettings>>(),
    issueApiToken: text("issue_api_token"),
    issueRevision: uuid("issue_revision"),
    eventFilter: jsonb("event_filter").notNull().$type<z.infer<typeof webhookFilter>>(),
    promptTemplate: text("prompt_template").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [index("webhook_triggers_bot_idx").on(table.botId, table.id)],
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: id(),
    triggerId: uuid("trigger_id")
      .notNull()
      .references(() => webhookTriggers.id, { onDelete: "cascade" }),
    deliveryId: text("delivery_id").notNull(),
    bodyDigest: text("body_digest"),
    status: webhookDeliveryStatusEnum("status").notNull(),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    receivedAt: time("received_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("webhook_deliveries_idempotency_idx").on(table.triggerId, table.deliveryId),
    uniqueIndex("webhook_deliveries_body_idx").on(table.triggerId, table.bodyDigest),
    index("webhook_deliveries_latest_idx").on(table.triggerId, table.receivedAt, table.id),
  ],
);
