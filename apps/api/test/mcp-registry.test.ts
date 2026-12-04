import { expect, test } from "bun:test";
import type { RpcInput } from "@kipivo/protocol";
import { eq } from "drizzle-orm";
import { mcpServers } from "@kipivo/db/schema";
import type { BotRuntime } from "@kipivo/agent-runtime";
import { harness, login, waitFor } from "./harness";

test("RPC scopes MCP registration to its owner and selected workspaces, and never returns headers", async () => {
  const app = await harness();
  try {
    const owner = await login(app.url);
    const other = await login(app.url);
    const input: RpcInput["mcp"]["save"] = {
      name: "Fixture MCP",
      endpointUrl: "https://fixture.example/mcp",
      transport: "streamable_http",
      availability: "selected",
      workspaceIds: [owner.workspace.id],
      headers: { Authorization: "Bearer fixture-credential" },
    };
    await expect(
      owner.client.mcp.save({ ...input, workspaceIds: [other.workspace.id] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      owner.client.mcp.save({ ...input, endpointUrl: "https://fixture.example/?secret=fixture" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const saved = await owner.client.mcp.save(input);
    expect(saved).toEqual({
      id: expect.any(String),
      name: input.name,
      endpointUrl: input.endpointUrl,
      availability: "selected",
      workspaceIds: input.workspaceIds,
      transport: "streamable_http",
      hasHeaders: true,
    });
    const [row] = await app.db.select().from(mcpServers).where(eq(mcpServers.id, saved.id));
    expect(row?.encryptedHeaders).toBeString();
    expect(row?.encryptedHeaders).not.toContain("fixture-credential");
    expect(await owner.client.mcp.list({ workspaceId: owner.workspace.id })).toEqual([saved]);
    expect(await other.client.mcp.list({ workspaceId: other.workspace.id })).toEqual([]);
    await expect(other.client.mcp.list({ workspaceId: owner.workspace.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(other.client.mcp.discover({ serverId: saved.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(other.client.mcp.remove({ serverId: saved.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const updated = await owner.client.mcp.save({ ...input, id: saved.id, headers: undefined });
    expect(updated.hasHeaders).toBe(true);
    const moved = await owner.client.mcp.save({
      ...input,
      id: saved.id,
      endpointUrl: "https://other.example/mcp",
      headers: undefined,
      availability: "all_workspaces",
      workspaceIds: [],
    });
    expect(moved.hasHeaders).toBe(false);
    const connection = await owner.client.mcp.connect({
      provider: "github",
      workspaceId: owner.workspace.id,
      token: "fixture_token",
      accountLabel: "GitHub team",
    });
    expect(connection).toMatchObject({
      provider: "github",
      hasHeaders: true,
      workspaceIds: [owner.workspace.id],
      availability: "selected",
    });
    expect(JSON.stringify(connection)).not.toContain("fixture_token");
    await expect(owner.client.mcp.save({ ...input, id: connection.id })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(other.client.mcp.remove({ serverId: connection.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await owner.client.mcp.remove({ serverId: connection.id });
    await owner.client.mcp.remove({ serverId: saved.id });
    expect(await owner.client.mcp.list({})).toEqual([]);
  } finally {
    await app.close();
  }
});

test("Bot MCP tools require an enabled server and honor approve and block exactly once", async () => {
  let serverId: string;
  const calls: string[] = [];
  const seen: unknown[] = [];
  const runtime: BotRuntime = {
    start(input, hooks) {
      return {
        steer: () => false,
        result: (async () => {
          const response = await hooks.mcpCall!(
            { serverId, tool: "publish", params: JSON.stringify({ text: input.prompt }) },
            AbortSignal.timeout(2_000),
          );
          seen.push(response);
          return { text: JSON.stringify(response) };
        })(),
      };
    },
  };
  const app = await harness({
    botRuntime: runtime,
    mcpExecute: async (_server, tool, params) => {
      calls.push(`${tool}:${params.text}`);
      return "recorded remote output";
    },
  });
  try {
    const actor = await login(app.url);
    const other = await login(app.url);
    const server = await actor.client.mcp.save({
      name: "Fixture",
      endpointUrl: "https://fixture.example/",
      availability: "all_workspaces",
      transport: "streamable_http",
      workspaceIds: [],
    });
    serverId = server.id;
    const bot = await actor.client.bots.create({
      name: "Bot",
      rolePrompt: "Try the tool",
      workspaceId: actor.workspace.id,
      defaultExecutor: "mock",
      runtimeMode: "cloud_pi",
      approvalMode: "ask",
    });
    await expect(
      other.client.mcp.setCapability({ botId: bot.id, serverId, enabled: true }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    async function send(content: string, expected: number) {
      await actor.client.messages.send({ botId: bot.id, content, dispatch: false });
      await waitFor(
        () => seen.length,
        (count) => count === expected,
        `turn ${expected}`,
      );
      return seen.at(-1);
    }
    expect(await send("Disabled", 1)).toEqual({ status: "rejected" });
    expect(calls).toEqual([]);
    await actor.client.mcp.setCapability({ botId: bot.id, serverId, enabled: true });
    expect(await actor.client.mcp.capabilities({ botId: bot.id })).toEqual([serverId]);
    expect(await send("Approved payload", 2)).toMatchObject({ status: "approval_required" });
    const [approval] = await actor.client.approvals.list({ botId: bot.id });
    expect(approval?.payload.description).toContain("Approved payload");
    expect(calls).toEqual([]);
    await Promise.all(
      [1, 2].map(() =>
        actor.client.approvals.decide({ approvalId: approval!.id, decision: "approve" }),
      ),
    );
    expect(calls).toEqual(["publish:Approved payload"]);
    await actor.client.approvalRules.upsert({
      workspaceId: actor.workspace.id,
      effect: "block",
      target: { kind: "tool", value: `mcp:${serverId}:publish` },
    });
    await actor.client.bots.update({ botId: bot.id, approvalMode: "never" });
    expect(await send("Blocked payload", 3)).toEqual({ status: "rejected" });
    expect(calls).toEqual(["publish:Approved payload"]);
  } finally {
    await app.close();
  }
});
