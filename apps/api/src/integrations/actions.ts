import type { AssessApproval } from "../bots/auto-approver";
import { audit } from "../observability";
import { mcpCall } from "@kipivo/protocol";
import { and, eq, isNull, sql } from "drizzle-orm";
import { lockApprovalPolicy, matchApprovalRule } from "../bots/approval-rules";
import { addBotMessage, type BotServices } from "../bots/bots";
import type { Tx } from "@kipivo/db/factory";
import {
  approvals,
  botCapabilities,
  bots,
  cloudTurns,
  mcpInvocations,
  mcpServers,
} from "@kipivo/db/schema";
import type { NotifyApproval } from "../push";
import { serverVisible, type integrationRegistry, type McpRow } from "./registry";

type Registry = ReturnType<typeof integrationRegistry>;
type Turn = Pick<typeof cloudTurns.$inferSelect, "id" | "botId" | "workspaceId" | "claimId">;
type Call = typeof mcpCall._output;
type Invocation = typeof mcpInvocations.$inferSelect;
type WorkspaceBot = { botId: string; workspaceId: string };

function toolTarget(serverId: string, tool: string) {
  return { kind: "tool", value: `mcp:${serverId}:${tool}` } as const;
}

function enabledServers(tx: BotServices["db"] | Tx, turn: WorkspaceBot, serverId?: string) {
  return tx
    .select({ server: mcpServers, mode: bots.approvalMode })
    .from(botCapabilities)
    .innerJoin(bots, eq(bots.id, botCapabilities.botId))
    .innerJoin(mcpServers, eq(mcpServers.id, botCapabilities.serverId))
    .where(
      and(
        eq(botCapabilities.botId, turn.botId),
        eq(bots.workspaceId, turn.workspaceId),
        isNull(bots.deletedAt),
        serverVisible(tx, turn.workspaceId),
        serverId ? eq(mcpServers.id, serverId) : undefined,
      ),
    );
}

export function integrationActions(
  { db, realtime }: Pick<BotServices, "db" | "realtime">,
  registry: Registry,
  notifyApproval: NotifyApproval,
  execute = registry.call,
  assess?: AssessApproval,
) {
  async function invoke(server: McpRow, action: Invocation, signal?: AbortSignal) {
    let text: string;
    try {
      text = await execute(server, action.tool, action.parameters, signal);
    } catch {
      await db
        .update(mcpInvocations)
        .set({ status: "failed" })
        .where(eq(mcpInvocations.turnId, action.turnId));
      return { status: "failed" as const };
    }
    await db
      .update(mcpInvocations)
      .set({ status: "complete" })
      .where(eq(mcpInvocations.turnId, action.turnId));
    return { status: "complete" as const, untrustedExternalText: text };
  }

  return {
    async catalog(turn: Turn, serverId: string | undefined, signal: AbortSignal) {
      const rows = await enabledServers(db, turn, serverId).limit(16);
      if (!serverId) return rows.map(({ server }) => ({ id: server.id, name: server.name }));
      const [entry] = rows;
      if (!entry) return [];
      return registry.catalog(entry.server, signal).catch(() => []);
    },

    async request(turn: Turn, call: Call, signal: AbortSignal) {
      const parsed = mcpCall.safeParse(call);
      if (!parsed.success || !turn.claimId || signal.aborted)
        return { status: "rejected" as const };
      let params: Record<string, unknown>;
      try {
        const value = JSON.parse(call.params);
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
        params = value;
      } catch {
        return { status: "rejected" as const };
      }
      const prepared = await db.transaction(async (tx) => {
        const [current] = await tx
          .select({ id: cloudTurns.id, content: cloudTurns.content, source: cloudTurns.source })
          .from(cloudTurns)
          .where(
            and(
              eq(cloudTurns.id, turn.id),
              eq(cloudTurns.claimId, turn.claimId!),
              eq(cloudTurns.status, "running"),
            ),
          )
          .for("update");
        if (!current || signal.aborted) return;
        const [previous] = await tx
          .select({ id: mcpInvocations.turnId })
          .from(mcpInvocations)
          .where(eq(mcpInvocations.turnId, turn.id));
        if (previous) return;
        await lockApprovalPolicy(tx, turn.workspaceId);
        const [entry] = await enabledServers(tx, turn, call.serverId);
        if (!entry) return;
        const { server, mode } = entry;
        const target = toolTarget(server.id, call.tool);
        const rule = await matchApprovalRule(tx, turn.workspaceId, target);
        if (rule === "block") return;
        const auto =
          rule !== "allow" &&
          mode === "auto" &&
          current.source === "user" &&
          (await assess?.({
            workspaceId: turn.workspaceId,
            botId: turn.botId,
            intent: current.content,
            target,
            description: JSON.stringify(params),
          }));
        if (signal.aborted) return;
        if (auto)
          audit("approval_auto_allowed", {
            workspace_id: turn.workspaceId,
            bot_id: turn.botId,
            reason: "user_intent_matched",
          });
        let approval: typeof approvals.$inferSelect | undefined;
        if (rule !== "allow" && mode !== "never" && !auto) {
          [approval] = await tx
            .insert(approvals)
            .values({
              workspaceId: turn.workspaceId,
              botId: turn.botId,
              kind: "external_action",
              expiresAt: new Date(Date.now() + 30 * 60_000),
              payload: sql`${JSON.stringify({ target, description: `${server.name}: ${call.tool}\n${JSON.stringify(params, null, 2)}` })}::text::jsonb`,
            })
            .returning();
          if (!approval) throw new Error("MCP approval could not be saved");
          await addBotMessage(tx, {
            botId: turn.botId,
            approvalId: approval.id,
            role: "system",
            kind: "approval_card",
            content: "",
          });
        }
        const [action] = await tx
          .insert(mcpInvocations)
          .values({
            turnId: turn.id,
            serverId: server.id,
            serverUrl: server.endpointUrl,
            approvalId: approval?.id,
            tool: call.tool,
            parameters: sql`${JSON.stringify(params)}::text::jsonb`,
            status: approval ? "pending" : "started",
          })
          .returning();
        if (!action) throw new Error("MCP invocation could not be saved");
        return { server, action, approval };
      });
      if (!prepared) return { status: "rejected" as const };
      if (prepared.approval) {
        await realtime.changed(turn.workspaceId);
        notifyApproval({
          approvalId: prepared.approval.id,
          workspaceId: turn.workspaceId,
          botId: turn.botId,
        });
        return { status: "approval_required" as const, approvalId: prepared.approval.id };
      }
      return invoke(prepared.server, prepared.action, signal);
    },

    async approve(approval: typeof approvals.$inferSelect) {
      const botId = approval.botId;
      if (!botId) return;
      const prepared = await db.transaction(async (tx) => {
        await lockApprovalPolicy(tx, approval.workspaceId);
        const [action] = await tx
          .select()
          .from(mcpInvocations)
          .where(
            and(eq(mcpInvocations.approvalId, approval.id), eq(mcpInvocations.status, "pending")),
          )
          .for("update");
        if (!action) return;
        const [entry] = await enabledServers(tx, { ...approval, botId }, action.serverId);
        const rule = await matchApprovalRule(
          tx,
          approval.workspaceId,
          toolTarget(action.serverId, action.tool),
        );
        const valid = entry && entry.server.endpointUrl === action.serverUrl && rule !== "block";
        await tx
          .update(mcpInvocations)
          .set({ status: valid ? "started" : "failed" })
          .where(eq(mcpInvocations.turnId, action.turnId));
        return { action, server: valid ? entry.server : undefined };
      });
      if (!prepared) return;
      const result = prepared.server && (await invoke(prepared.server, prepared.action));
      const content =
        result && result.status === "complete"
          ? JSON.stringify({ source: "MCP", untrustedExternalText: result.untrustedExternalText })
          : "MCP tool call could not be completed.";
      await db.transaction((tx) =>
        addBotMessage(tx, {
          botId,
          approvalId: approval.id,
          role: "system",
          kind: "text",
          content,
        }),
      );
      await realtime.changed(approval.workspaceId);
    },
  };
}
