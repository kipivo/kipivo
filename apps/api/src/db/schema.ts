import {
  artifactKind,
  capabilities,
  errorCode,
  maxArtifactBytes,
  type PushPlatform,
  runStatus,
} from "@kipivo/protocol";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { z } from "zod";
import { user } from "./auth-schema";

export * from "./auth-schema";
const time = (name: string) => timestamp(name, { withTimezone: true });
const id = () =>
  uuid("id")
    .primaryKey()
    .$defaultFn(() => Bun.randomUUIDv7());
export const status = pgEnum("run_status", runStatus.enum);
export const errors = pgEnum("run_error_code", errorCode.enum);
export const kind = pgEnum("artifact_kind", artifactKind.enum);
export const runnerKind = pgEnum("runner_kind", ["local", "sandbox"]);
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
    status: taskStatus("status").notNull().default("open"),
  },
  (table) => [index("tasks_project_idx").on(table.projectId)],
);
export const runs = pgTable(
  "runs",
  {
    id: id(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id),
    parentRunId: uuid("parent_run_id").references((): AnyPgColumn => runs.id),
    runnerId: uuid("runner_id").references(() => runners.id),
    executor: text("executor").notNull(),
    model: text("model"),
    branch: text("branch"),
    baseSha: text("base_sha"),
    headSha: text("head_sha"),
    mergedSha: text("merged_sha"),
    status: status("status").notNull().default("queued"),
    feedback: text("feedback"),
    summary: text("summary"),
    errorCode: errors("error_code"),
    createdAt: time("created_at").notNull().defaultNow(),
    startedAt: time("started_at"),
    finishedAt: time("finished_at"),
    dispatchDeadline: time("dispatch_deadline"),
    ackedSeq: integer("acked_seq").notNull().default(0),
  },
  (table) => [
    index("runs_task_idx").on(table.taskId, table.createdAt),
    index("runs_parent_idx").on(table.parentRunId),
    index("runs_runner_status_idx").on(table.runnerId, table.status),
    index("runs_queue_idx").on(table.status, table.createdAt),
  ],
);
export const events = pgTable(
  "events",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").$type<z.infer<ReturnType<typeof z.json>>>(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.seq] }),
    check("positive_event_seq", sql`${table.seq} > 0`),
  ],
);
export const artifacts = pgTable(
  "artifacts",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id),
    kind: kind("kind").notNull(),
    content: text("content").notNull(),
    truncated: boolean("truncated").notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.kind] }),
    check(
      "artifact_max_bytes",
      sql`octet_length(${table.content}) <= ${sql.raw(String(maxArtifactBytes))}`,
    ),
  ],
);

export const pushTokens = pgTable(
  "push_tokens",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    platform: text("platform").$type<PushPlatform>().notNull(),
    token: text("token").notNull().unique(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("push_tokens_user_idx").on(table.userId),
    check("push_tokens_platform", sql`${table.platform} in ('ios', 'android')`),
  ],
);
