import type { RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, eq, exists, or, inArray, asc } from "drizzle-orm";
import { lockApprovalPolicy } from "../bots/approval-rules";
import { ownedBot } from "../bots/bots";
import { requireWorkspaceAccess, workspaceIdsWithAccess, workspaceMembership } from "../access";
import type { Db, Tx } from "@kipivo/db/factory";
import {
  botCapabilities,
  connections,
  mcpServers,
  mcpServerWorkspaces,
  workspaceMembers,
  workspaces,
} from "@kipivo/db/schema";
import { credentialsVault } from "./credentials";
import { discoverTools, withMcp } from "./mcp";
import { integrationUrl } from "./network";

export type McpRow = typeof mcpServers.$inferSelect;
type Row = McpRow;
function serverDto(row: Row, workspaceIds: string[], provider?: "github" | null) {
  const { id, name, transport, availability, endpointUrl, encryptedHeaders } = row;
  return {
    id,
    name,
    transport,
    availability,
    endpointUrl,
    hasHeaders: !!encryptedHeaders,
    workspaceIds,
    ...(provider ? { provider } : {}),
  };
}

export function serverVisible(db: Db | Tx, workspaceId: string) {
  return or(
    and(
      eq(mcpServers.availability, "all_workspaces"),
      exists(
        db
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(and(eq(workspaces.id, workspaceId), eq(workspaces.ownerId, mcpServers.ownerId))),
      ),
    ),
    exists(
      db
        .select({ id: mcpServerWorkspaces.serverId })
        .from(mcpServerWorkspaces)
        .where(
          and(
            eq(mcpServerWorkspaces.serverId, mcpServers.id),
            eq(mcpServerWorkspaces.workspaceId, workspaceId),
            exists(
              db
                .select({ id: workspaceMembers.userId })
                .from(workspaceMembers)
                .where(
                  and(
                    workspaceMembership(mcpServers.ownerId, mcpServerWorkspaces.workspaceId),
                    inArray(workspaceMembers.role, ["owner", "maintainer"]),
                  ),
                ),
            ),
          ),
        ),
    ),
  );
}

export function integrationRegistry(db: Db, secret: string, legacySecret?: string) {
  const vault = credentialsVault(secret, "mcp-credentials", legacySecret);
  const scope = (row: { ownerId: string; id: string }) => `${row.ownerId}:${row.id}`;
  async function owned(db: Db | Tx, userId: string, id: string) {
    const [row] = await db
      .select()
      .from(mcpServers)
      .where(and(eq(mcpServers.ownerId, userId), eq(mcpServers.id, id)));
    if (!row) throw new ORPCError("NOT_FOUND");
    return row;
  }

  function decrypted(server: McpRow) {
    const headers = server.encryptedHeaders
      ? JSON.parse(vault.open(server.encryptedHeaders, scope(server)))
      : undefined;
    return { ...server, headers };
  }

  return {
    async connect(
      userId: string,
      { accountLabel, provider, token, workspaceId }: RpcInput["mcp"]["connect"],
    ) {
      return db.transaction(async (tx) => {
        await requireWorkspaceAccess(tx, userId, workspaceId, "maintainer", true);
        const id = Bun.randomUUIDv7();
        const [server] = await tx
          .insert(mcpServers)
          .values({
            id,
            name: accountLabel,
            ownerId: userId,
            endpointUrl: "https://api.githubcopilot.com/mcp/",
            availability: "selected",
            transport: "streamable_http",
            encryptedHeaders: vault.seal(
              JSON.stringify({ Authorization: `Bearer ${token}` }),
              scope({ ownerId: userId, id }),
            ),
          })
          .returning();
        if (!server) throw new Error("Could not create connector");
        await tx.insert(mcpServerWorkspaces).values({ serverId: id, workspaceId });
        await tx.insert(connections).values({ serverId: id, workspaceId, provider, accountLabel });
        return serverDto(server, [workspaceId], provider);
      });
    },
    async capabilities(userId: string, botId: string) {
      const bot = await ownedBot(db, userId, botId);
      const rows = await db
        .select({ id: mcpServers.id })
        .from(botCapabilities)
        .innerJoin(mcpServers, eq(botCapabilities.serverId, mcpServers.id))
        .where(
          and(
            eq(botCapabilities.botId, botId),
            eq(mcpServers.ownerId, userId),
            serverVisible(db, bot.workspaceId),
          ),
        );
      return rows.map(({ id }) => id);
    },
    async setCapability(
      userId: string,
      { botId, serverId, enabled }: RpcInput["mcp"]["setCapability"],
    ) {
      await db.transaction(async (tx) => {
        const bot = await ownedBot(tx, userId, botId, true, "maintainer");
        await lockApprovalPolicy(tx, bot.workspaceId);
        if (!enabled) {
          await tx
            .delete(botCapabilities)
            .where(and(eq(botCapabilities.botId, botId), eq(botCapabilities.serverId, serverId)));
          return;
        }
        const [server] = await tx
          .select({ id: mcpServers.id })
          .from(mcpServers)
          .where(
            and(
              eq(mcpServers.id, serverId),
              eq(mcpServers.ownerId, userId),
              serverVisible(tx, bot.workspaceId),
            ),
          );
        if (!server) throw new ORPCError("NOT_FOUND");
        await tx.insert(botCapabilities).values({ botId, serverId }).onConflictDoNothing();
      });
    },
    catalog: (server: McpRow, signal?: AbortSignal) => discoverTools(decrypted(server), { signal }),
    async call(
      server: McpRow,
      tool: string,
      parameters: Record<string, unknown>,
      signal?: AbortSignal,
    ) {
      return withMcp(
        decrypted(server),
        async (client, deadline) => {
          const result = await client.callTool({ name: tool, arguments: parameters }, undefined, {
            signal: deadline,
          });
          if (result.isError) throw new Error("MCP tool failed");
          const content = Array.isArray(result.content) ? result.content : [];
          return content
            .filter((item) => item.type === "text" && typeof item.text === "string")
            .map((item) => item.text as string)
            .join("\n")
            .replaceAll("\0", "")
            .slice(0, 6000);
        },
        { signal },
      );
    },
    async list(userId: string, workspaceId?: string) {
      if (workspaceId) await requireWorkspaceAccess(db, userId, workspaceId);
      const rows = await db
        .select({ server: mcpServers, provider: connections.provider })
        .from(mcpServers)
        .leftJoin(connections, eq(connections.serverId, mcpServers.id))
        .where(eq(mcpServers.ownerId, userId))
        .orderBy(asc(mcpServers.name), asc(mcpServers.id));
      if (!rows.length) return [];
      const scopes = await db
        .select()
        .from(mcpServerWorkspaces)
        .where(
          inArray(
            mcpServerWorkspaces.serverId,
            rows.map(({ server }) => server.id),
          ),
        );
      const assignments = new Map<string, string[]>();
      for (const row of scopes) {
        const ids = assignments.get(row.serverId) ?? [];
        ids.push(row.workspaceId);
        assignments.set(row.serverId, ids);
      }
      return rows
        .map(({ server, provider }) =>
          serverDto(server, assignments.get(server.id) ?? [], provider),
        )
        .filter(
          (row) =>
            !workspaceId ||
            row.availability === "all_workspaces" ||
            row.workspaceIds.includes(workspaceId),
        );
    },

    async save(userId: string, { id, headers, workspaceIds, ...fields }: RpcInput["mcp"]["save"]) {
      const endpoint = (() => {
        try {
          const url = integrationUrl(fields.endpointUrl);
          // Configuration is visible in metadata. Credentials belong in headers.
          if (url.search) throw new Error("Credentials cannot use the query string");
          return url;
        } catch {
          throw new ORPCError("BAD_REQUEST");
        }
      })();
      return db.transaction(async (tx) => {
        if (workspaceIds.length) {
          const matching = await tx
            .select({ id: workspaces.id })
            .from(workspaces)
            .where(
              and(
                inArray(workspaces.id, workspaceIds),
                inArray(workspaces.id, workspaceIdsWithAccess(tx, userId, "maintainer")),
              ),
            );
          if (matching.length !== workspaceIds.length) throw new ORPCError("NOT_FOUND");
        }
        const serverId = id ?? Bun.randomUUIDv7();
        const [previous] = id
          ? await tx
              .select()
              .from(mcpServers)
              .where(and(eq(mcpServers.id, id), eq(mcpServers.ownerId, userId)))
              .for("update")
          : [];
        if (id && !previous) throw new ORPCError("NOT_FOUND");
        if (previous) {
          const [managed] = await tx
            .select({ id: connections.id })
            .from(connections)
            .where(eq(connections.serverId, previous.id));
          if (managed) throw new ORPCError("CONFLICT");
        }
        const encryptedHeaders =
          headers === undefined && previous?.endpointUrl === endpoint.href
            ? previous.encryptedHeaders
            : headers && Object.values(headers).some(Boolean)
              ? vault.seal(JSON.stringify(headers), scope({ id: serverId, ownerId: userId }))
              : null;
        const values = { ...fields, endpointUrl: endpoint.href, encryptedHeaders };
        const [row] = previous
          ? await tx.update(mcpServers).set(values).where(eq(mcpServers.id, serverId)).returning()
          : await tx
              .insert(mcpServers)
              .values({ ...values, id: serverId, ownerId: userId })
              .returning();
        if (!row) throw new ORPCError("NOT_FOUND");
        await tx.delete(mcpServerWorkspaces).where(eq(mcpServerWorkspaces.serverId, serverId));
        if (workspaceIds.length)
          await tx
            .insert(mcpServerWorkspaces)
            .values(workspaceIds.map((workspaceId) => ({ serverId, workspaceId })));
        return serverDto(row, workspaceIds);
      });
    },

    async remove(userId: string, id: string) {
      const [row] = await db
        .delete(mcpServers)
        .where(and(eq(mcpServers.id, id), eq(mcpServers.ownerId, userId)))
        .returning({ id: mcpServers.id });
      if (!row) throw new ORPCError("NOT_FOUND");
    },

    async discover(userId: string, id: string) {
      const server = await owned(db, userId, id);
      try {
        return await discoverTools(decrypted(server));
      } catch {
        throw new ORPCError("BAD_GATEWAY");
      }
    },
  };
}
