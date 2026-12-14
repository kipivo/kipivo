import type { Bot, BotFolder, BotTurn } from "@kipivo/protocol/domain";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Query mappings only. schema.ts owns the SQLite baseline and its constraints.
export const bots = sqliteTable("bots", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  name: text("name").notNull(),
  avatar: text("avatar").notNull(),
  skills: text("skills_json", { mode: "json" }).$type<Bot["skills"]>().notNull(),
  environment: text("environment").$type<Bot["environment"]>().notNull(),
  instructions: text("instructions").notNull(),
  modelProfile: text("model_profile").notNull(),
  memory: text("memory").notNull(),
  createdAt: text("created_at").notNull(),
});

export const folders = sqliteTable("bot_folders", {
  workspaceId: text("workspace_id").notNull(),
  botId: text("bot_id").notNull(),
  projectId: text("project_id").primaryKey(),
  access: text("access").$type<BotFolder["access"]>().notNull(),
});

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  name: text("name").notNull(),
  kind: text("kind").$type<BotFolder["kind"]>().notNull(),
  rootPath: text("root_path").notNull(),
  defaultBranch: text("default_branch"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  version: integer("version").notNull(),
});

export const turns = sqliteTable("bot_turns", {
  seq: integer("seq").primaryKey(),
  id: text("id").notNull(),
  workspaceId: text("workspace_id").notNull(),
  botId: text("bot_id").notNull(),
  threadId: text("thread_id").notNull(),
  requestId: text("request_id").notNull(),
  requestDigest: text("request_digest"),
  attachmentDigest: text("attachment_digest"),
  answeredBy: text("answered_by"),
  autoRoute: integer("auto_route", { mode: "boolean" }),
  initiatedBy: text("initiated_by").$type<NonNullable<BotTurn["initiatedBy"]>>(),
  question: text("question").notNull(),
  search: text("search"),
  smartSearch: integer("smart_search", { mode: "boolean" }).notNull(),
  answer: text("answer").notNull(),
  projectIds: text("project_ids_json", { mode: "json" }).$type<string[]>().notNull(),
  references: text("references_json", { mode: "json" }).$type<BotTurn["references"]>().notNull(),
  createdAt: text("created_at").notNull(),
  runId: text("run_id"),
});
