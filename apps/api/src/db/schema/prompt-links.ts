import { index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { time } from "./columns";
import { projects, workspaces } from "./inventory";

export const promptLinks = pgTable(
  "prompt_links",
  {
    refHash: text("ref_hash").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    encryptedText: text("encrypted_text").notNull(),
    expiresAt: time("expires_at").notNull(),
  },
  (table) => [
    index("prompt_links_workspace_idx").on(table.workspaceId),
    index("prompt_links_project_idx").on(table.projectId),
    index("prompt_links_creator_idx").on(table.createdByUserId),
    index("prompt_links_expiry_idx").on(table.expiresAt),
  ],
);
