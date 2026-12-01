import type { PushLocale, PushPlatform } from "@kipivo/protocol";
import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { id, time } from "./columns";

export const pushTokens = pgTable(
  "push_tokens",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    platform: text("platform").$type<PushPlatform>().notNull(),
    locale: text("locale").$type<PushLocale>().notNull().default("en"),
    runProgress: boolean("run_progress").notNull().default(false),
    token: text("token").notNull().unique(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("push_tokens_user_idx").on(table.userId),
    check("push_tokens_platform", sql`${table.platform} in ('ios', 'android')`),
    check("push_tokens_locale", sql`${table.locale} in ('en', 'zh')`),
  ],
);
