import {
  checkpointRestoreStatus,
  deliveryMode,
  errorCode,
  maxArtifactBytes,
  runStatus,
  runFlowMode,
  runInputKind,
  type runTimings,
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
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { z } from "zod";
import { bots, messages, routines } from "./bots";
import { artifactType } from "./artifact-kind";
import { files } from "./files";
import { id, time } from "./columns";
import { projectMergeStrategy, runners, tasks } from "./inventory";
import { user } from "./auth";
import { sandboxComputers } from "./sandbox";

export const status = pgEnum("run_status", runStatus.enum);
export const errors = pgEnum("run_error_code", errorCode.enum);
export const delivery = pgEnum("run_delivery_mode", deliveryMode.enum);
export const restoreStatus = pgEnum("checkpoint_restore_status", checkpointRestoreStatus.enum);
export const reviewSide = pgEnum("run_review_side", ["old", "new"]);
export const flowMode = pgEnum("run_flow_mode", runFlowMode.enum);
export const inputKind = pgEnum("run_input_kind", runInputKind.enum);
export const dispatchSource = pgEnum("bot_dispatch_source", [
  "user",
  "external",
  "routine",
  "webhook",
]);

export const runs = pgTable(
  "runs",
  {
    id: id(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id),
    botId: uuid("bot_id").references(() => bots.id),
    messageId: uuid("message_id").references(() => messages.id),
    parentMessageId: uuid("parent_message_id").references(() => messages.id),
    subagentLabel: text("subagent_label"),
    conflictResolution: boolean("conflict_resolution").notNull().default(false),
    routineId: uuid("routine_id").references(() => routines.id),
    sandboxComputerId: uuid("sandbox_computer_id").references(() => sandboxComputers.id),
    dispatchSource: dispatchSource("dispatch_source"),
    parentRunId: uuid("parent_run_id").references((): AnyPgColumn => runs.id),
    runnerId: uuid("runner_id").references(() => runners.id),
    executor: text("executor").notNull(),
    flowMode: flowMode("flow_mode").notNull().default("run"),
    profile: text("executor_profile"),
    preferredRunnerId: uuid("preferred_runner_id").references(() => runners.id),
    model: text("model"),
    branch: text("branch"),
    baseSha: text("base_sha"),
    headSha: text("head_sha"),
    changedFiles: text("changed_files").array(),
    mergedSha: text("merged_sha"),
    deliveryMode: delivery("delivery_mode").notNull().default("squash"),
    mergeStrategy: projectMergeStrategy("merge_strategy").notNull().default("squash"),
    issueTransitionRevision: uuid("issue_transition_revision"),
    checkpointSha: text("checkpoint_sha"),
    checkpointRestoreStatus: restoreStatus("checkpoint_restore_status"),
    checkpointRestoreBranch: text("checkpoint_restore_branch"),
    checkpointRestoreError: errors("checkpoint_restore_error"),
    status: status("status").notNull().default("queued"),
    feedback: text("feedback"),
    summary: text("summary"),
    errorCode: errors("error_code"),
    createdAt: time("created_at").notNull().defaultNow(),
    startedAt: time("started_at"),
    finishedAt: time("finished_at"),
    dispatchDeadline: time("dispatch_deadline"),
    ackedSeq: integer("acked_seq").notNull().default(0),
    timings: jsonb("timings").$type<z.infer<typeof runTimings>>(),
  },
  (table) => [
    index("runs_summary_trgm_idx").using("gin", table.summary.op("gin_trgm_ops")),
    index("runs_summary_fts_idx").using(
      "gin",
      sql`to_tsvector('simple'::regconfig, coalesce(${table.summary}, ''))`,
    ),
    index("runs_task_idx").on(table.taskId, table.createdAt),
    index("runs_bot_idx").on(table.botId, table.status),
    index("runs_message_idx").on(table.messageId),
    index("runs_parent_message_idx").on(table.parentMessageId),
    index("runs_routine_idx").on(table.routineId),
    index("runs_sandbox_status_idx").on(table.sandboxComputerId, table.status),
    index("runs_parent_idx").on(table.parentRunId),
    index("runs_runner_status_idx").on(table.runnerId, table.status),
    index("runs_pending_restore_idx")
      .on(table.runnerId, table.dispatchDeadline)
      .where(sql`${table.checkpointRestoreStatus} = 'pending'`),
    index("runs_dispatch_deadline_idx")
      .on(table.dispatchDeadline)
      .where(sql`${table.dispatchDeadline} is not null`),
    index("runs_queue_idx").on(table.status, table.createdAt),
    index("runs_preferred_queued_idx")
      .on(table.preferredRunnerId, table.createdAt)
      .where(sql`${table.status} = 'queued' and ${table.preferredRunnerId} is not null`),
  ],
);
export const runInputs = pgTable(
  "run_inputs",
  {
    id: id(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    authorUserId: uuid("author_user_id").references(() => user.id, { onDelete: "set null" }),
    kind: inputKind("kind").notNull(),
    message: text("message").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
    receivedAt: time("received_at"),
  },
  (table) => [index("run_inputs_run_idx").on(table.runId, table.id)],
);
export const runReviewComments = pgTable(
  "run_review_comments",
  {
    id: id(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id),
    authorUserId: uuid("author_user_id").references(() => user.id, { onDelete: "set null" }),
    filePath: text("file_path").notNull(),
    lineStart: integer("line_start").notNull(),
    lineEnd: integer("line_end").notNull(),
    side: reviewSide("side").notNull(),
    body: text("body").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("run_review_comments_run_idx").on(table.runId),
    check(
      "run_review_comments_line_range",
      sql`${table.lineStart} > 0 and ${table.lineEnd} >= ${table.lineStart}`,
    ),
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
    kind: artifactType("kind").notNull(),
    content: text("content").notNull(),
    fileId: uuid("file_id").references((): AnyPgColumn => files.id, { onDelete: "set null" }),
    truncated: boolean("truncated").notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.kind] }),
    index("artifacts_file_idx")
      .on(table.fileId)
      .where(sql`${table.fileId} is not null`),
    check(
      "artifact_max_bytes",
      sql`octet_length(${table.content}) <= ${sql.raw(String(maxArtifactBytes))}`,
    ),
  ],
);
