import {
  memoryScope as memoryScopeSchema,
  skillAvailability,
  suggestionStatus,
  suggestionTarget,
} from "@kipivo/protocol";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { bots, messages } from "./bots";
import { id, time } from "./columns";
import { projects, workspaces } from "./inventory";

import { runs } from "./runs";

export const memoryScope = pgEnum("memory_scope", memoryScopeSchema.enum);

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
    index("memories_content_trgm_idx").using("gin", table.content.op("gin_trgm_ops")),
    index("memories_content_fts_idx").using(
      "gin",
      sql`to_tsvector('simple'::regconfig, coalesce(${table.content}, ''))`,
    ),
    check("memory_scope_matches_bot", sql`(${table.scope} = 'bot') = (${table.botId} is not null)`),
    index("memories_workspace_scope_idx").on(table.workspaceId, table.scope, table.botId, table.id),
    index("memories_bot_idx").on(table.botId),
    index("memories_source_idx").on(table.sourceMessageId),
  ],
);

export const suggestionTargetType = pgEnum("memory_suggestion_target", suggestionTarget.enum);
export const suggestionStatusType = pgEnum("memory_suggestion_status", suggestionStatus.enum);
export const memorySuggestions = pgTable(
  "memory_suggestions",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    botId: uuid("bot_id").references(() => bots.id, { onDelete: "set null" }),
    sourceRunId: uuid("source_run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    suggestedContent: text("suggested_content").notNull(),
    targetKind: suggestionTargetType("target_kind").notNull(),
    status: suggestionStatusType("status").notNull().default("pending"),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("memory_suggestions_pending_idx").on(table.workspaceId, table.status, table.id),
    index("memory_suggestions_source_idx").on(table.sourceRunId),
  ],
);

export const skillAvailabilityType = pgEnum("skill_availability", skillAvailability.enum);

export const skills = pgTable(
  "skills",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text("name").notNull(),
    description: text("description"),
    availability: skillAvailabilityType("availability").notNull().default("selected"),
    instructions: text("instructions").notNull(),
    createdByBotId: uuid("created_by_bot_id").references(() => bots.id),
  },
  (table) => [
    uniqueIndex("skills_workspace_name_idx").on(table.workspaceId, table.name),
    index("skills_created_by_bot_idx").on(table.createdByBotId),
    check(
      "bot_skills_workspace_only",
      sql`${table.createdByBotId} is null or ${table.availability} = 'selected'`,
    ),
  ],
);

export const skillWorkspaces = pgTable(
  "skill_workspaces",
  {
    skillId: uuid("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.skillId, table.workspaceId] }),
    index("skill_workspaces_workspace_idx").on(table.workspaceId, table.skillId),
  ],
);
