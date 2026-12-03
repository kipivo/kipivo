import { sql } from "drizzle-orm";
import { mergeStrategy, projectKind, workspaceRole, type capabilities } from "@kipivo/protocol";
import {
  boolean,
  check,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  uuid,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { z } from "zod";
import { user } from "./auth";
import { approvalMode, id, time } from "./columns";
import { bots } from "./bots";

export const runnerKind = pgEnum("runner_kind", ["local", "sandbox"]);
export const projectKindEnum = pgEnum("project_kind", projectKind.enum);
export const projectMergeStrategy = pgEnum("merge_strategy", mergeStrategy.enum);
export const taskStatus = pgEnum("task_status", ["open", "closed"]);

export const memberRole = pgEnum("workspace_role", workspaceRole.enum);
export const workspaces = pgTable(
  "workspaces",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => user.id),
    name: text("name").notNull(),
    isPersonal: boolean("is_personal").notNull().default(false),
  },
  (table) => [
    uniqueIndex("workspaces_personal_owner_idx")
      .on(table.ownerId)
      .where(sql`${table.isPersonal} = true`),
    index("workspaces_primary_owner_idx").on(table.ownerId),
  ],
);
export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: memberRole("role").notNull(),
    joinedAt: time("joined_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId] }),
    index("workspace_members_user_idx").on(table.userId),
  ],
);
export const workspaceInvitations = pgTable(
  "workspace_invitations",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: memberRole("role").$type<"maintainer" | "member">().notNull(),
    tokenHash: text("token_hash").notNull(),
    invitedBy: uuid("invited_by").references(() => user.id, { onDelete: "set null" }),
    expiresAt: time("expires_at").notNull(),
    acceptedAt: time("accepted_at"),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("workspace_invitations_token_idx").on(table.tokenHash),
    index("workspace_invitations_expiry_idx").on(table.expiresAt),
    check("workspace_invitations_role_check", sql`${table.role} in ('maintainer', 'member')`),
  ],
);
export const runners = pgTable(
  "runners",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text("name").notNull(),
    registeredByUserId: uuid("registered_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    kind: runnerKind("kind").notNull().default("local"),
    labels: text("labels")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    capabilities: jsonb("capabilities").$type<z.infer<typeof capabilities>>(),
    lastSeenAt: time("last_seen_at"),
    connectionId: uuid("connection_id"),
    away: boolean("away").notNull().default(false),
    disconnectedAt: time("disconnected_at"),
  },
  (table) => [
    index("runners_workspace_idx").on(table.workspaceId),
    index("runners_registrant_idx").on(table.registeredByUserId),
  ],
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
  frozenAt: time("frozen_at"),
});
export const projects = pgTable(
  "projects",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    kind: projectKindEnum("kind").notNull().default("git"),
    name: text("name").notNull(),
    repoUrl: text("repo_url"),
    defaultBranch: text("default_branch"),
    requiredLabels: text("required_labels")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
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
    requiredLabels: text("required_labels")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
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
