import { mcpAvailability, mcpTransport } from "@kipivo/protocol";
import { index, jsonb, pgEnum, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { approvals } from "./approvals";
import { bots } from "./bots";
import { cloudTurns } from "./cloud";
import { user } from "./auth";
import { id, time } from "./columns";
import { workspaces } from "./inventory";

export const mcpTransportType = pgEnum("mcp_transport", mcpTransport.enum);
export const mcpAvailabilityType = pgEnum("mcp_availability", mcpAvailability.enum);
export const mcpServers = pgTable(
  "mcp_servers",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    endpointUrl: text("endpoint_url").notNull(),
    transport: mcpTransportType("transport").notNull(),
    availability: mcpAvailabilityType("availability").notNull(),
    encryptedHeaders: text("encrypted_headers"),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [index("mcp_servers_owner_idx").on(table.ownerId, table.id)],
);

export const mcpServerWorkspaces = pgTable(
  "mcp_server_workspaces",
  {
    serverId: uuid("server_id")
      .notNull()
      .references(() => mcpServers.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.serverId, table.workspaceId] }),
    index("mcp_server_workspaces_workspace_idx").on(table.workspaceId, table.serverId),
  ],
);

export const botCapabilities = pgTable(
  "bot_capabilities",
  {
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    serverId: uuid("server_id")
      .notNull()
      .references(() => mcpServers.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.botId, table.serverId] }),
    index("bot_capabilities_server_idx").on(table.serverId),
  ],
);

export const mcpInvocationState = pgEnum("mcp_invocation_state", [
  "pending",
  "started",
  "complete",
  "failed",
]);
export const mcpInvocations = pgTable(
  "mcp_invocations",
  {
    turnId: uuid("turn_id")
      .primaryKey()
      .references(() => cloudTurns.id, { onDelete: "cascade" }),
    serverId: uuid("server_id")
      .notNull()
      .references(() => mcpServers.id, { onDelete: "cascade" }),
    serverUrl: text("server_url").notNull(),
    approvalId: uuid("approval_id")
      .unique()
      .references(() => approvals.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    parameters: jsonb("parameters").$type<Record<string, unknown>>().notNull(),
    status: mcpInvocationState("status").notNull(),
  },
  (table) => [index("mcp_invocations_server_idx").on(table.serverId)],
);

export const connections = pgTable(
  "connections",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    serverId: uuid("server_id")
      .notNull()
      .unique()
      .references(() => mcpServers.id, { onDelete: "cascade" }),
    provider: text("provider").$type<"github">().notNull(),
    accountLabel: text("account_label").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [index("connections_workspace_idx").on(table.workspaceId, table.id)],
);
