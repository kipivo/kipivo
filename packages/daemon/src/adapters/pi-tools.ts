import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { HarnessRunContext, McpToolDescriptor } from "@kipivo/core";

const wrapResult = (outputJson: string, ok: boolean): AgentToolResult<{ ok: boolean }> => ({
  content: [{ type: "text", text: outputJson }],
  details: { ok },
});

function readTool(ctx: HarnessRunContext): AgentTool {
  return {
    name: "read",
    label: "Read File",
    description: "Read a file inside the isolated project worktree",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = params as { path: string };
      const res = await ctx.executeTool({
        toolName: "read",
        targetPath: p.path,
        arguments: { path: p.path },
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };
}

function writeTool(ctx: HarnessRunContext): AgentTool {
  return {
    name: "write",
    label: "Write File",
    description: "Write a file inside the isolated project worktree",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = params as { path: string; content: string };
      const res = await ctx.executeTool({
        toolName: "write",
        targetPath: p.path,
        arguments: { path: p.path, content: p.content },
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };
}

function editTool(ctx: HarnessRunContext): AgentTool {
  return {
    name: "edit",
    label: "Edit File",
    description: "Replace an exact target snippet in a file inside the isolated project worktree",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        target: { type: "string" },
        replacement: { type: "string" },
      },
      required: ["path", "target", "replacement"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = params as { path: string; target: string; replacement: string };
      const res = await ctx.executeTool({
        toolName: "edit",
        targetPath: p.path,
        arguments: { path: p.path, target: p.target, replacement: p.replacement },
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };
}

function listTool(ctx: HarnessRunContext): AgentTool {
  return {
    name: "list",
    label: "List Directory",
    description: "List files and directories inside the isolated project worktree",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = (params ?? {}) as { path?: string };
      const res = await ctx.executeTool({
        toolName: "list",
        ...(p.path ? { targetPath: p.path } : {}),
        arguments: { path: p.path ?? "." },
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };
}

function grepTool(ctx: HarnessRunContext): AgentTool {
  return {
    name: "grep",
    label: "Search Worktree",
    description: "Search for a text pattern inside the isolated project worktree",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        path: { type: "string" },
        maxMatches: { type: "number" },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = params as { pattern: string; path?: string; maxMatches?: number };
      const res = await ctx.executeTool({
        toolName: "grep",
        ...(p.path ? { targetPath: p.path } : {}),
        arguments: {
          pattern: p.pattern,
          ...(p.path ? { path: p.path } : {}),
          ...(p.maxMatches !== undefined ? { maxMatches: p.maxMatches } : {}),
        },
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };
}

function gitDiffTool(ctx: HarnessRunContext): AgentTool {
  return {
    name: "git_diff",
    label: "Worktree Git Diff",
    description: "Inspect the unified git diff of changes in the isolated worktree",
    parameters: {
      type: "object",
      properties: { baseRef: { type: "string" } },
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = (params ?? {}) as { baseRef?: string };
      const res = await ctx.executeTool({
        toolName: "git_diff",
        arguments: p.baseRef ? { baseRef: p.baseRef } : {},
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };
}

function checkpointTool(ctx: HarnessRunContext): AgentTool {
  return {
    name: "checkpoint_create",
    label: "Create Checkpoint",
    description: "Commit a snapshot checkpoint inside the isolated worktree branch",
    parameters: {
      type: "object",
      properties: { message: { type: "string" } },
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = (params ?? {}) as { message?: string };
      const res = await ctx.executeTool({
        toolName: "checkpoint_create",
        arguments: p.message ? { message: p.message } : {},
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };
}

function bashTool(ctx: HarnessRunContext): AgentTool {
  return {
    name: "bash",
    label: "Run Shell Command",
    description: "Execute a shell command inside the isolated project worktree (approval-gated)",
    parameters: {
      type: "object",
      properties: { cmd: { type: "string" } },
      required: ["cmd"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = params as { cmd: string };
      const res = await ctx.executeTool({
        toolName: "bash",
        arguments: { cmd: p.cmd },
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };
}

export function createRunnerBridgedTools(
  ctx: HarnessRunContext,
  mcpTools: readonly McpToolDescriptor[],
): AgentTool[] {
  const bridgedMcpTools: AgentTool[] = mcpTools.map((tool) => {
    const actionName = `mcp.${tool.serverId}.${tool.toolName}`;
    return {
      name: actionName,
      label: `${tool.serverId}:${tool.toolName}`,
      description: `${tool.description} (PolicyEngine & Approval gated)`,
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: true,
      },
      execute: async (_id, params) => {
        const args =
          params && typeof params === "object" ? (params as Record<string, unknown>) : {};
        const res = await ctx.executeTool({
          toolName: actionName,
          arguments: args,
        });
        return wrapResult(res.outputJson, res.ok);
      },
    };
  });

  return [
    readTool(ctx),
    writeTool(ctx),
    editTool(ctx),
    listTool(ctx),
    grepTool(ctx),
    gitDiffTool(ctx),
    checkpointTool(ctx),
    bashTool(ctx),
    ...bridgedMcpTools,
  ];
}
