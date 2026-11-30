import { cloudTurnStatus as cloudTurnStatusSchema } from "@kipivo/protocol";
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { approvals } from "./approvals";
import { bots, messages, routines } from "./bots";
import { projects, workspaces } from "./inventory";
import { dispatchSource, runs } from "./runs";

export const cloudTurnStatus = pgEnum("cloud_turn_status", cloudTurnStatusSchema.enum);

export const cloudTurns = pgTable(
  "cloud_turns",
  {
    id: uuid("id")
      .primaryKey()
      .references((): AnyPgColumn => messages.id),
    replyId: uuid("reply_id")
      .unique()
      .references((): AnyPgColumn => messages.id),
    botId: uuid("bot_id")
      .notNull()
      .references((): AnyPgColumn => bots.id),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    routineId: uuid("routine_id").references((): AnyPgColumn => routines.id),
    source: dispatchSource("source").notNull(),
    content: text("content").notNull(),
    projectId: uuid("project_id").references((): AnyPgColumn => projects.id),
    isolated: boolean("isolated").notNull().default(false),
    channelBindingId: uuid("channel_binding_id"),
    guestQuestion: boolean("guest_question").notNull().default(false),
    status: cloudTurnStatus("status").notNull().default("queued"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    claimId: uuid("claim_id"),
    dispatchPrompt: text("dispatch_prompt"),
    dispatchAllowed: boolean("dispatch_allowed").notNull().default(true),
    approvalId: uuid("approval_id")
      .unique()
      .references((): AnyPgColumn => approvals.id),
    runId: uuid("run_id")
      .unique()
      .references((): AnyPgColumn => runs.id),
  },
  (table) => [
    index("cloud_turns_queue_idx").on(table.status, table.id),
    index("cloud_turns_bot_idx").on(table.botId, table.id),
    uniqueIndex("cloud_turns_running_bot_idx")
      .on(table.botId)
      .where(sql`${table.status} = 'running'`),
  ],
);
