import { computerScope, computerState } from "@kipivo/protocol";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { bots } from "./bots";
import { runners, workspaces } from "./inventory";

export const sandboxScope = pgEnum("sandbox_scope", computerScope.enum);
export const sandboxState = pgEnum("sandbox_state", computerState.enum);
export const sandboxProvider = pgEnum("sandbox_provider", ["docker", "fly"]);

export const sandboxComputers = pgTable(
  "sandbox_computers",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    botId: uuid("bot_id").references((): AnyPgColumn => bots.id),
    runnerId: uuid("runner_id")
      .notNull()
      .unique()
      .references(() => runners.id),
    scope: sandboxScope("scope").notNull(),
    name: text("name").notNull(),
    provider: sandboxProvider("provider").notNull().default("docker"),
    state: sandboxState("state").notNull().default("suspended"),
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "sandbox_scope_bot_check",
      sql`(${table.scope} = 'private') = (${table.botId} is not null)`,
    ),
    uniqueIndex("sandbox_team_workspace_idx")
      .on(table.workspaceId)
      .where(sql`${table.scope} = 'team'`),
    uniqueIndex("sandbox_private_bot_idx")
      .on(table.botId)
      .where(sql`${table.scope} = 'private'`),
    index("sandbox_workspace_idx").on(table.workspaceId, table.id),
    index("sandbox_idle_idx")
      .on(table.lastActiveAt, table.id)
      .where(sql`${table.state} = 'running'`),
  ],
);

export const sandboxBillingLeases = pgTable(
  "sandbox_billing_leases",
  {
    computerId: uuid("computer_id")
      .primaryKey()
      .references(() => sandboxComputers.id, { onDelete: "cascade" }),
    reservationId: uuid("reservation_id").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("sandbox_billing_leases_expiry_idx").on(table.expiresAt)],
);

export const sandboxRemovals = pgTable(
  "sandbox_removals",
  {
    id: uuid("id").primaryKey(),
    runnerId: uuid("runner_id").notNull(),
    provider: sandboxProvider("provider").notNull(),
    retryAt: timestamp("retry_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("sandbox_removals_due_idx").on(table.provider, table.retryAt)],
);
