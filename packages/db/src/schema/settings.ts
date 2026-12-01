import { approvalMode, credentialProvider, thinkingLevel } from "@kipivo/protocol";
import { sql } from "drizzle-orm";
import { bigint, check, index, integer, pgEnum, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { billingSource } from "./billing";
import { bots } from "./bots";
import { id, time } from "./columns";
import { workspaces } from "./inventory";
import { runs } from "./runs";

export const providerType = pgEnum("provider_credential_kind", credentialProvider.enum);
export const defaultApproval = pgEnum("settings_approval_mode", approvalMode.enum);
export const defaultThinking = pgEnum("settings_thinking_level", thinkingLevel.enum);
export const providerCredentials = pgTable(
  "provider_credentials",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    provider: providerType("provider").notNull(),
    label: text("label").notNull(),
    baseUrl: text("base_url"),
    encryptedApiKey: text("encrypted_api_key").notNull(),
    keyHint: text("key_hint").notNull(),
    inputCentsPerMillion: integer("input_cents_per_million").notNull(),
    outputCentsPerMillion: integer("output_cents_per_million").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [index("provider_credentials_owner_idx").on(table.ownerId, table.id)],
);

const preferenceColumns = () => ({
  credentialId: uuid("credential_id").references(() => providerCredentials.id, {
    onDelete: "set null",
  }),
  defaultModel: text("default_model"),
  defaultThinkingLevel: defaultThinking("default_thinking_level"),
  defaultApprovalMode: defaultApproval("default_approval_mode"),
  dailySpendLimitCents: integer("daily_spend_limit_cents"),
  updatedAt: time("updated_at").notNull().defaultNow(),
});

export const userPreferences = pgTable("user_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  ...preferenceColumns(),
  monthlySpendLimitCents: integer("monthly_spend_limit_cents"),
  quietHoursStart: text("quiet_hours_start"),
  quietHoursEnd: text("quiet_hours_end"),
  quietTimezone: text("quiet_timezone"),
});

export const workspaceOverrides = pgTable("workspace_overrides", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  ...preferenceColumns(),
});

export const usageLedger = pgTable(
  "usage_ledger",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    botId: uuid("bot_id").references(() => bots.id),
    runId: uuid("run_id").references(() => runs.id),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    billingSource: billingSource("billing_source").notNull().default("byok"),
    sandboxSeconds: integer("sandbox_seconds").notNull().default(0),
    storageBytes: bigint("storage_bytes", { mode: "number" }).notNull().default(0),
    estimatedMicrocents: bigint("estimated_microcents", { mode: "number" }).notNull(),
    settledAt: time("settled_at"),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    check(
      "usage_ledger_nonnegative",
      sql`${table.estimatedMicrocents} >= 0 and ${table.inputTokens} >= 0 and ${table.outputTokens} >= 0`,
    ),
    check(
      "usage_ledger_metered_counters",
      sql`least(${table.cacheReadTokens}, ${table.cacheWriteTokens}, ${table.reasoningTokens}, ${table.sandboxSeconds}, ${table.storageBytes}) >= 0`,
    ),
    index("usage_ledger_user_recent_idx").on(table.userId, table.createdAt),
    index("usage_ledger_workspace_recent_idx").on(table.workspaceId, table.createdAt),
    index("usage_ledger_unsettled_idx")
      .on(table.createdAt, table.id)
      .where(sql`${table.settledAt} is null`),
  ],
);
