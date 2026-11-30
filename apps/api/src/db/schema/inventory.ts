import { sql } from "drizzle-orm";
import { mergeStrategy, type capabilities } from "@kipivo/protocol";
import {
  boolean,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { z } from "zod";
import { user } from "./auth";
import { approvalMode, id, time } from "./columns";
import { bots } from "./bots";

export const runnerKind = pgEnum("runner_kind", ["local", "sandbox"]);
export const projectMergeStrategy = pgEnum("merge_strategy", mergeStrategy.enum);
export const taskStatus = pgEnum("task_status", ["open", "closed"]);

export const workspaces = pgTable("workspaces", {
  id: id(),
  ownerId: uuid("owner_id")
    .notNull()
    .unique()
    .references(() => user.id),
  name: text("name").notNull(),
});
export const runners = pgTable(
  "runners",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text("name").notNull(),
    kind: runnerKind("kind").notNull().default("local"),
    capabilities: jsonb("capabilities").$type<z.infer<typeof capabilities>>(),
    lastSeenAt: time("last_seen_at"),
    connectionId: uuid("connection_id"),
    away: boolean("away").notNull().default(false),
    disconnectedAt: time("disconnected_at"),
  },
  (table) => [index("runners_workspace_idx").on(table.workspaceId)],
);
export const runnerTokens = pgTable("runner_tokens", {
  id: id(),
  runnerId: uuid("runner_id")
    .notNull()
    .unique()
    .references(() => runners.id),
  tokenHash: text("token_hash").notNull().unique(),
  tokenPrefix: text("token_prefix").notNull(),
  revokedAt: time("revoked_at"),
});
export const projects = pgTable(
  "projects",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text("name").notNull(),
    repoUrl: text("repo_url").notNull(),
    defaultBranch: text("default_branch").notNull(),
    mergeStrategy: projectMergeStrategy("merge_strategy").notNull().default("squash"),
    defaultModel: text("default_model"),
    defaultApprovalMode: approvalMode("default_approval_mode"),
    reviewerBotId: uuid("reviewer_bot_id").references((): AnyPgColumn => bots.id, {
      onDelete: "set null",
    }),
  },
  (table) => [index("projects_workspace_idx").on(table.workspaceId)],
);
export const bindings = pgTable(
  "runner_project_bindings",
  {
    runnerId: uuid("runner_id")
      .notNull()
      .references(() => runners.id),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    localPath: text("local_path").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runnerId, table.projectId] }),
    index("bindings_project_idx").on(table.projectId),
  ],
);
export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    title: text("title").notNull(),
    prompt: text("prompt").notNull(),
    fileIds: uuid("file_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    status: taskStatus("status").notNull().default("open"),
  },
  (table) => [
    index("tasks_title_trgm_idx").using("gin", table.title.op("gin_trgm_ops")),
    index("tasks_title_fts_idx").using(
      "gin",
      sql`to_tsvector('simple'::regconfig, coalesce(${table.title}, ''))`,
    ),
    index("tasks_prompt_trgm_idx").using("gin", table.prompt.op("gin_trgm_ops")),
    index("tasks_prompt_fts_idx").using(
      "gin",
      sql`to_tsvector('simple'::regconfig, coalesce(${table.prompt}, ''))`,
    ),
    index("tasks_project_idx").on(table.projectId),
  ],
);
