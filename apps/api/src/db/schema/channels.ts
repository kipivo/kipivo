import { sql } from "drizzle-orm";
import { channelProvider as providerSchema } from "@kipivo/protocol";
import { index, pgEnum, pgTable, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { approvals } from "./approvals";
import { user } from "./auth";
import { bots } from "./bots";
import { id, time } from "./columns";
import { workspaces } from "./inventory";

export const channelProvider = pgEnum("channel_provider", providerSchema.enum);

export const channelBindings = pgTable(
  "channel_bindings",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    provider: channelProvider("provider").notNull(),
    chatId: text("chat_id").notNull(),
    actorId: text("actor_id").notNull(),
    authorizedUserId: uuid("authorized_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    label: text("label"),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("channel_bindings_provider_chat_idx").on(table.provider, table.chatId),
    index("channel_bindings_bot_idx").on(table.botId, table.workspaceId),
  ],
);

export const channelLinkChallenges = pgTable(
  "channel_link_challenges",
  {
    codeHash: text("code_hash").primaryKey(),
    provider: channelProvider("provider").notNull().default("telegram"),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    expiresAt: time("expires_at").notNull(),
  },
  (table) => [index("channel_link_challenges_bot_expiry_idx").on(table.botId, table.expiresAt)],
);

export const channelUpdateReceipts = pgTable(
  "channel_update_receipts",
  {
    provider: channelProvider("provider").notNull(),
    updateId: text("update_id").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.provider, table.updateId] })],
);

export const channelOutbox = pgTable(
  "channel_outbox",
  {
    id: id(),
    bindingId: uuid("binding_id")
      .notNull()
      .references(() => channelBindings.id, { onDelete: "cascade" }),
    eventKey: text("event_key").notNull(),
    text: text("text").notNull(),
    approvalId: uuid("approval_id").references(() => approvals.id, { onDelete: "cascade" }),
    sentMessageId: text("sent_message_id"),
    deliveredAt: time("delivered_at"),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("channel_outbox_binding_event_idx").on(table.bindingId, table.eventKey),
    index("channel_outbox_pending_idx")
      .on(table.createdAt, table.id)
      .where(sql`${table.deliveredAt} is null`),
  ],
);
