import {
  approvalEffect,
  approvalKind as approvalKindSchema,
  approvalMode as approvalModeSchema,
  approvalStatus as approvalStatusSchema,
  approvalTarget,
  type approvalPayload,
  botMessageKind,
  botMessageRole,
  botRuntimeMode,
  artifactKind,
  capabilities,
  errorCode,
  maxArtifactBytes,
  memoryScope as memoryScopeSchema,
  type PushPlatform,
  type PushLocale,
  routineMode as routineModeSchema,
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
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { z } from "zod";
import { user } from "./auth-schema";
import { dispatchSource } from "./bot-enums";
import { sandboxComputers } from "./sandbox-schema";

export * from "./auth-schema";
export * from "./channel-schema";
export * from "./sandbox-schema";
export * from "./cloud-schema";
export { dispatchSource } from "./bot-enums";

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
export const runtimeMode = pgEnum("bot_runtime_mode", botRuntimeMode.enum);
export const approvalMode = pgEnum("approval_mode", approvalModeSchema.enum);
export const messageRole = pgEnum("message_role", botMessageRole.enum);
export const messageKind = pgEnum("message_kind", botMessageKind.enum);
export const approvalKind = pgEnum("approval_kind", approvalKindSchema.enum);
export const approvalStatus = pgEnum("approval_status", approvalStatusSchema.enum);
export const ruleTargetKind = pgEnum("approval_target_kind", approvalTarget.shape.kind.enum);
export const ruleEffect = pgEnum("approval_rule_effect", approvalEffect.enum);

export const routineMode = pgEnum("routine_mode", routineModeSchema.enum);
export const memoryScope = pgEnum("memory_scope", memoryScopeSchema.enum);

type ApprovalPayload = z.infer<typeof approvalPayload>;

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
    runtimeMode: runtimeMode("runtime_mode").notNull().default("runner_executor"),
    preferredRunnerId: uuid("preferred_runner_id").references(() => runners.id),
    approvalMode: approvalMode("approval_mode").notNull().default("ask"),
    createdAt: time("created_at").notNull().defaultNow(),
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
    runId: uuid("run_id").references((): AnyPgColumn => runs.id),
    projectId: uuid("project_id").references(() => projects.id),
    approvalId: uuid("approval_id").references(() => approvals.id),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("messages_bot_idx").on(table.botId, table.id),
    index("messages_run_idx").on(table.runId),
    index("messages_project_idx").on(table.projectId),
    index("messages_approval_idx").on(table.approvalId),
  ],
);

export const memories = pgTable(
  "memories",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    botId: uuid("bot_id").references(() => bots.id),
    scope: memoryScope("scope").notNull(),
    content: text("content").notNull(),
    sourceMessageId: uuid("source_message_id").references(() => messages.id),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    check("memory_scope_matches_bot", sql`(${table.scope} = 'bot') = (${table.botId} is not null)`),
    index("memories_workspace_scope_idx").on(table.workspaceId, table.scope, table.botId, table.id),
    index("memories_bot_idx").on(table.botId),
    index("memories_source_idx").on(table.sourceMessageId),
  ],
);

export const skills = pgTable(
  "skills",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text("name").notNull(),
    instructions: text("instructions").notNull(),
    createdByBotId: uuid("created_by_bot_id").references(() => bots.id),
  },
  (table) => [
    uniqueIndex("skills_workspace_name_idx").on(table.workspaceId, table.name),
    index("skills_created_by_bot_idx").on(table.createdByBotId),
  ],
);

export const approvals = pgTable(
  "approvals",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id),
    runId: uuid("run_id").references((): AnyPgColumn => runs.id),
    kind: approvalKind("kind").notNull(),
    payload: jsonb("payload").$type<ApprovalPayload>().notNull(),
    status: approvalStatus("status").notNull().default("pending"),
    requestId: uuid("request_id"),
    expiresAt: time("expires_at"),
    decidedBy: uuid("decided_by").references(() => user.id),
    decidedAt: time("decided_at"),
  },
  (table) => [
    index("approvals_bot_idx").on(table.botId, table.id),
    index("approvals_run_idx").on(table.runId, table.id),
    index("approvals_workspace_pending_idx")
      .on(table.workspaceId, table.id)
      .where(sql`${table.status} = 'pending'`),
    index("approvals_expiry_idx")
      .on(table.expiresAt, table.id)
      .where(sql`${table.status} = 'pending' and ${table.expiresAt} is not null`),
    uniqueIndex("approvals_request_idx").on(table.runId, table.requestId),
    uniqueIndex("approvals_active_takeover_idx")
      .on(table.runId)
      .where(sql`${table.kind} = 'human_takeover' and ${table.status} = 'pending'`),
  ],
);

export const approvalRules = pgTable(
  "approval_rules",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    targetKind: ruleTargetKind("target_kind").notNull(),
    targetValue: text("target_value").notNull(),
    targetKey: text("target_key").notNull(),
    effect: ruleEffect("effect").notNull(),
  },
  (table) => [
    uniqueIndex("approval_rules_target_idx").on(
      table.workspaceId,
      table.targetKind,
      table.targetKey,
      table.effect,
    ),
  ],
);

export const runs = pgTable(
  "runs",
  {
    id: id(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id),
    botId: uuid("bot_id").references(() => bots.id),
    messageId: uuid("message_id").references(() => messages.id),
    routineId: uuid("routine_id").references(() => routines.id),
    sandboxComputerId: uuid("sandbox_computer_id").references(() => sandboxComputers.id),
    dispatchSource: dispatchSource("dispatch_source"),
    parentRunId: uuid("parent_run_id").references((): AnyPgColumn => runs.id),
    runnerId: uuid("runner_id").references(() => runners.id),
    executor: text("executor").notNull(),
    preferredRunnerId: uuid("preferred_runner_id").references(() => runners.id),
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
    index("runs_bot_idx").on(table.botId, table.status),
    index("runs_message_idx").on(table.messageId),
    index("runs_routine_idx").on(table.routineId),
    index("runs_sandbox_status_idx").on(table.sandboxComputerId, table.status),
    index("runs_parent_idx").on(table.parentRunId),
    index("runs_runner_status_idx").on(table.runnerId, table.status),
    index("runs_queue_idx").on(table.status, table.createdAt),
    index("runs_preferred_queued_idx")
      .on(table.preferredRunnerId, table.createdAt)
      .where(sql`${table.status} = 'queued' and ${table.preferredRunnerId} is not null`),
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
    locale: text("locale").$type<PushLocale>().notNull().default("en"),
    token: text("token").notNull().unique(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("push_tokens_user_idx").on(table.userId),
    check("push_tokens_platform", sql`${table.platform} in ('ios', 'android')`),
    check("push_tokens_locale", sql`${table.locale} in ('en', 'zh')`),
  ],
);
