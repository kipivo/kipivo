import {
  botLimitCode,
  botMessageKind,
  botMessageRole,
  botRuntimeMode,
  routineMode as routineModeSchema,
} from "@kipivo/protocol";
import { sql } from "drizzle-orm";
import { boolean, index, pgEnum, pgTable, text, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { approvals } from "./approvals";
import { approvalMode, id, time } from "./columns";
export { approvalMode } from "./columns";
import { projects, runners, workspaces } from "./inventory";
import { runs } from "./runs";
import { sandboxComputers } from "./sandbox";

export const runtimeMode = pgEnum("bot_runtime_mode", botRuntimeMode.enum);
export const messageRole = pgEnum("message_role", botMessageRole.enum);
export const messageFailure = pgEnum("bot_message_failure", botLimitCode.enum);
export const messageKind = pgEnum("message_kind", botMessageKind.enum);
export const routineMode = pgEnum("routine_mode", routineModeSchema.enum);

export const bots = pgTable(
  "bots",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text("name").notNull(),
    rolePrompt: text("role_prompt").notNull(),
    defaultProjectId: uuid("default_project_id").references(() => projects.id),
    sandboxComputerId: uuid("sandbox_computer_id").references(
      (): AnyPgColumn => sandboxComputers.id,
    ),
    defaultExecutor: text("default_executor").notNull(),
    defaultModel: text("default_model"),
    requiredLabels: text("required_labels")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    runtimeMode: runtimeMode("runtime_mode").notNull().default("runner_executor"),
    preferredRunnerId: uuid("preferred_runner_id").references(() => runners.id),
    approvalMode: approvalMode("approval_mode").notNull().default("ask"),
    createdAt: time("created_at").notNull().defaultNow(),
    pinnedAt: time("pinned_at"),
    snoozedUntil: time("snoozed_until"),
    deletedAt: time("deleted_at"),
  },
  (table) => [
    index("bots_workspace_active_idx")
      .on(table.workspaceId, table.name, table.id)
      .where(sql`${table.deletedAt} is null`),
    index("bots_default_project_idx").on(table.defaultProjectId),
  ],
);

export const routines = pgTable(
  "routines",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id),
    name: text("name").notNull(),
    cron: text("cron").notNull(),
    timezone: text("timezone").notNull(),
    prompt: text("prompt").notNull(),
    mode: routineMode("mode").notNull(),
    endsAt: time("ends_at"),
    onlyNotifyOnChange: boolean("only_notify_on_change").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    nextRunAt: time("next_run_at"),
    lastRunAt: time("last_run_at"),
    deletedAt: time("deleted_at"),
  },
  (table) => [
    index("routines_workspace_idx").on(table.workspaceId),
    index("routines_bot_idx").on(table.botId, table.id),
    index("routines_next_run_idx")
      .on(table.nextRunAt, table.id)
      .where(
        sql`${table.enabled} and ${table.deletedAt} is null and ${table.nextRunAt} is not null`,
      ),
    index("routines_ends_idx")
      .on(table.endsAt, table.id)
      .where(sql`${table.enabled} and ${table.deletedAt} is null and ${table.nextRunAt} is null`),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id),
    role: messageRole("role").notNull(),
    kind: messageKind("kind").notNull(),
    content: text("content").notNull(),
    executor: text("executor"),
    model: text("model"),
    failureCode: messageFailure("failure_code"),
    fileIds: uuid("file_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    runId: uuid("run_id").references((): AnyPgColumn => runs.id),
    projectId: uuid("project_id").references(() => projects.id),
    approvalId: uuid("approval_id").references(() => approvals.id),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("messages_content_trgm_idx").using("gin", table.content.op("gin_trgm_ops")),
    index("messages_content_fts_idx").using(
      "gin",
      sql`to_tsvector('simple'::regconfig, coalesce(${table.content}, ''))`,
    ),
    index("messages_bot_idx").on(table.botId, table.id),
    index("messages_run_idx").on(table.runId),
    index("messages_project_idx").on(table.projectId),
    index("messages_approval_idx").on(table.approvalId),
  ],
);
