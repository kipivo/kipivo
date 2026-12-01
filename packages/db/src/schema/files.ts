import { fileKind, type FileMetadata } from "@kipivo/protocol";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { id, time } from "./columns";
import { workspaces } from "./inventory";
import { runs } from "./runs";
import { artifactType } from "./artifact-kind";

export const fileType = pgEnum("file_kind", fileKind.enum);

export const files = pgTable(
  "files",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    uploaderId: uuid("uploader_id").references(() => user.id, { onDelete: "set null" }),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").$type<FileMetadata["mimeType"]>().notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull().unique(),
    kind: fileType("kind").notNull(),
    runId: uuid("run_id").references((): AnyPgColumn => runs.id),
    artifactKind: artifactType("artifact_kind"),
    expiresAt: time("expires_at"),
    purgeRetryAt: time("purge_retry_at"),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [
    check("files_positive_size", sql`${table.sizeBytes} > 0`),
    index("files_workspace_idx").on(table.workspaceId, table.id),
    index("files_expiry_idx")
      .on(table.expiresAt, table.id)
      .where(sql`${table.expiresAt} is not null`),
    unique("files_run_artifact_key").on(table.runId, table.artifactKind),
    check(
      "files_artifact_scope",
      sql`(${table.kind} = 'artifact_blob' AND ${table.runId} IS NOT NULL AND ${table.artifactKind} IS NOT NULL) OR (${table.kind} = 'attachment' AND ${table.runId} IS NULL AND ${table.artifactKind} IS NULL) OR (${table.kind}::text = 'preview_asset' AND ${table.runId} IS NOT NULL AND ${table.artifactKind} IS NULL)`,
    ),
  ],
);

// Storage keys outlive the transaction that erases account and file metadata.
export const accountFileDeletions = pgTable("account_file_deletions", {
  storageKey: text("storage_key").primaryKey(),
  retryAt: timestamp("retry_at", { withTimezone: true }).defaultNow().notNull(),
});
