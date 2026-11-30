import {
  approvalEffect,
  approvalSource,
  terminalMeta,
  type approvalAnswers,
  approvalKind as approvalKindSchema,
  approvalStatus as approvalStatusSchema,
  approvalTarget,
  type approvalPayload,
} from "@kipivo/protocol";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { z } from "zod";
import { user } from "./auth";
import { bots } from "./bots";
import { id, time } from "./columns";
import { projects, runners, workspaces } from "./inventory";
import { runs } from "./runs";

export const approvalKind = pgEnum("approval_kind", approvalKindSchema.enum);
export const approvalSourceType = pgEnum("approval_source", approvalSource.enum);
export const approvalStatus = pgEnum("approval_status", approvalStatusSchema.enum);
export const ruleTargetKind = pgEnum("approval_target_kind", approvalTarget.shape.kind.enum);
export const ruleEffect = pgEnum("approval_rule_effect", approvalEffect.enum);

type ApprovalPayload = z.infer<typeof approvalPayload>;

export const approvals = pgTable(
  "approvals",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    botId: uuid("bot_id").references(() => bots.id),
    runId: uuid("run_id").references((): AnyPgColumn => runs.id),
    kind: approvalKind("kind").notNull(),
    payload: jsonb("payload").$type<ApprovalPayload>().notNull(),
    status: approvalStatus("status").notNull().default("pending"),
    requestId: uuid("request_id"),
    source: approvalSourceType("source").notNull().default("run"),
    terminalRunnerId: uuid("terminal_runner_id").references(() => runners.id),
    terminalMeta: jsonb("terminal_meta").$type<z.infer<typeof terminalMeta>>(),
    terminalConcurrent: boolean("terminal_concurrent").notNull().default(false),
    terminalClaimedAt: time("terminal_claimed_at"),

    expiresAt: time("expires_at"),
    decidedBy: uuid("decided_by").references(() => user.id),
    decidedAt: time("decided_at"),
    note: text("note"),
    answers: jsonb("answers").$type<z.infer<typeof approvalAnswers>>(),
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
    uniqueIndex("approvals_terminal_request_idx").on(table.terminalRunnerId, table.requestId),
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

export const projectPathRules = pgTable(
  "project_path_rules",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    globPattern: text("glob_pattern").notNull(),
    minApproverRole: text("min_approver_role").$type<"maintainer" | "owner">().notNull(),
    requireManualAsk: boolean("require_manual_ask").notNull().default(true),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (row) => [
    uniqueIndex("project_path_rules_project_glob_idx").on(row.projectId, row.globPattern),
    check("project_path_rules_role_check", sql`${row.minApproverRole} in ('maintainer', 'owner')`),
  ],
);
