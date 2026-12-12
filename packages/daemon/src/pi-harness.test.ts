import assert from "node:assert/strict";
import test from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { BudgetGuard, type HarnessRunContext } from "@kipivo/core";
import { PiHarnessAdapter } from "./pi-harness.js";

function makeBaseContext(executeTool: HarnessRunContext["executeTool"]): HarnessRunContext {
  return {
    run: {
      id: "run_pi_1",
      workspaceId: "ws_1",
      taskId: "task_1",
      projectId: "proj_1",
      executionId: "exec_1",
      status: "running",
      executorMode: "api",
      parentRunId: null,
      forkFromCheckpointId: null,
      createdAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
      version: 1,
    },
    task: {
      id: "task_1",
      workspaceId: "ws_1",
      projectId: "proj_1",
      prompt: "Create GitHub issue via MCP",
      createdAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
      version: 1,
    },
    project: {
      id: "proj_1",
      workspaceId: "ws_1",
      name: "demo",
      kind: "git",
      rootPath: "/tmp/demo",
      createdAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
      version: 1,
    },
    skills: [],
    executeTool,
    emitStreamChunk: () => {},
  };
}

test("PiHarnessAdapter bridges registered MCP tools through Core executeTool and enforces BudgetGuard", async () => {
  const invokedTools: string[] = [];
  let turn = 0;

  const mcpStreamFn: StreamFn = (model) => {
    const stream = createAssistantMessageEventStream();
    turn += 1;
    setImmediate(() => {
      const msg: AssistantMessage = {
        role: "assistant",
        content:
          turn === 1
            ? [
                {
                  type: "toolCall",
                  id: "tc_mcp_1",
                  name: "mcp.github.create_issue",
                  arguments: { title: "Track GA release" },
                },
              ]
            : [{ type: "text", text: "Issue created via policy-gated MCP tool." }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 100,
          output: 50,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 150,
          cost: { input: 0.001, output: 0.001, cacheRead: 0, cacheWrite: 0, total: 0.002 },
        },
        stopReason: turn === 1 ? "toolUse" : "stop",
        timestamp: Date.now(),
      };
      stream.push({ type: "done", reason: turn === 1 ? "toolUse" : "stop", message: msg });
    });
    return stream;
  };

  const budget = new BudgetGuard({ maxTotalTokens: 1000, maxCostUsd: 0.05 });
  const adapter = new PiHarnessAdapter({
    streamFn: mcpStreamFn,
    budget,
    mcpTools: [
      {
        serverId: "github",
        toolName: "create_issue",
        description: "Create a GitHub issue",
        readOnly: false,
      },
    ],
  });

  const result = await adapter.runSession(
    makeBaseContext(async (req) => {
      invokedTools.push(req.toolName);
      return { ok: true, outputJson: JSON.stringify({ issueNumber: 42 }) };
    }),
  );

  assert.equal(invokedTools.includes("mcp.github.create_issue"), true);
  assert.match(result.summary, /Issue created/);
  assert.equal(budget.snapshot().totalTokens, 300);

  // Tight budget aborts run deterministically
  const tightBudget = new BudgetGuard({ maxTotalTokens: 50 });
  const abortAdapter = new PiHarnessAdapter({
    streamFn: (model) => {
      const stream = createAssistantMessageEventStream();
      setImmediate(() => {
        const msg: AssistantMessage = {
          role: "assistant",
          content: [{ type: "text", text: "Expensive reply" }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: {
            input: 400,
            output: 200,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 600,
            cost: { input: 0.01, output: 0.01, cacheRead: 0, cacheWrite: 0, total: 0.02 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        };
        stream.push({ type: "done", reason: "stop", message: msg });
      });
      return stream;
    },
    budget: tightBudget,
  });

  await assert.rejects(
    () => abortAdapter.runSession(makeBaseContext(async () => ({ ok: true, outputJson: "{}" }))),
    /BudgetGuard aborted run/,
  );
});
