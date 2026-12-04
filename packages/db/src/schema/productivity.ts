import { notificationKind, snippetScope } from "@kipivo/protocol";
import { sql } from "drizzle-orm";
import { index, pgEnum, pgTable, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { id, time } from "./columns";
import { workspaces } from "./inventory";
import { bots } from "./bots";
import { skills } from "./memory";

export const noticeKind = pgEnum("notification_kind", notificationKind.enum);
export const promptSnippetScope = pgEnum("prompt_snippet_scope", snippetScope.enum);
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    eventKey: text("event_key").notNull(),
    kind: noticeKind("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    targetPath: text("target_path").notNull(),
    readAt: time("read_at"),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("notifications_user_workspace_idx").on(table.userId, table.workspaceId, table.id),
    index("notifications_unread_idx")
      .on(table.userId, table.workspaceId)
      .where(sql`${table.readAt} is null`),
    uniqueIndex("notifications_event_idx").on(table.userId, table.workspaceId, table.eventKey),
  ],
);
export const promptSnippets = pgTable(
  "prompt_snippets",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    template: text("template").notNull(),
    scope: promptSnippetScope("scope").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("prompt_snippets_personal_slug_idx")
      .on(table.workspaceId, table.userId, table.slug)
      .where(sql`${table.scope} = 'personal'`),
    uniqueIndex("prompt_snippets_workspace_slug_idx")
      .on(table.workspaceId, table.slug)
      .where(sql`${table.scope} = 'workspace'`),
  ],
);
export const workspaceExportGrants = pgTable(
  "workspace_export_grants",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    secretHash: text("secret_hash").notNull(),
    confirmationHash: text("confirmation_hash").notNull(),
    approvedBy: uuid("approved_by").references(() => user.id, { onDelete: "cascade" }),
    expiresAt: time("expires_at").notNull(),
  },
  (table) => [index("workspace_export_grants_expiry_idx").on(table.expiresAt)],
);

export const botTemplateSkills = pgTable(
  "bot_template_skills",
  {
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    skillId: uuid("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.botId, table.skillId] })],
);
