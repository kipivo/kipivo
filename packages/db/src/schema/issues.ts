import { issueProvider } from "@kipivo/protocol";
import { index, pgEnum, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, time } from "./columns";
import { projects, tasks, workspaces } from "./inventory";
import { runs } from "./runs";
import { webhookTriggers } from "./webhooks";

export const issueProviderEnum = pgEnum("issue_provider", issueProvider.enum);

export const issueLinks = pgTable(
  "issue_links",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    triggerId: uuid("trigger_id")
      .notNull()
      .references(() => webhookTriggers.id, { onDelete: "cascade" }),
    provider: issueProviderEnum("provider").notNull(),
    externalId: text("external_id").notNull(),
    externalUrl: text("external_url").notNull(),
    externalStatus: text("external_status").notNull(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    syncStatus: text("sync_status").notNull().default("active"),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("issue_links_target_idx").on(table.projectId, table.provider, table.externalId),
    uniqueIndex("issue_links_task_idx").on(table.taskId),
  ],
);

export const issueOutbox = pgTable(
  "issue_outbox",
  {
    id: id(),
    linkId: uuid("link_id")
      .notNull()
      .references(() => issueLinks.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    phase: text("phase").$type<"awaiting_review" | "completed" | "merged">().notNull(),
    revision: uuid("revision").notNull(),
    status: text("status").notNull().default("pending"),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("issue_outbox_event_idx").on(table.linkId, table.runId, table.phase),
    index("issue_outbox_pending_idx").on(table.status, table.updatedAt),
  ],
);
