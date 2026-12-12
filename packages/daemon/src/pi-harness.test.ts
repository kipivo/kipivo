import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { BudgetGuard, ProviderPool, type HarnessRunContext } from "@kipivo/core";
import { PiHarnessAdapter, readTranscriptRecords } from "./pi-harness.js";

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

test("Wave 3 PiHarnessAdapter supports ProviderPool failover, edit/grep/git_diff/checkpoint tools, live steering, and redacted JSONL fork transcripts", async () => {
  const transcriptDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-pi-transcripts-"));
  try {
    const seenModels: string[] = [];
    const seenTools: string[] = [];
    const seenPrompts: string[] = [];
    let activeAdapter: PiHarnessAdapter | null = null;
    let callIdx = 0;

    const pool = new ProviderPool([
      { name: "primary", provider: "openai", modelId: "gpt-primary-flaky", priority: 1 },
      { name: "backup", provider: "anthropic", modelId: "claude-backup-ok", priority: 2 },
    ]);

    const streamFn: StreamFn = (model, context) => {
      seenModels.push(model.id);
      const stream = createAssistantMessageEventStream();
      setImmediate(() => {
        if (model.id === "gpt-primary-flaky") {
          stream.push({
            type: "error",
            reason: "error",
            error: {
              role: "assistant",
              content: [],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              stopReason: "error",
              errorMessage: "Simulated 429 rate limit",
              timestamp: Date.now(),
            },
          });
          return;
        }

        callIdx += 1;
        seenPrompts.push(JSON.stringify(context));

        if (callIdx === 1) {
          // Trigger live queued steering during the active session
          activeAdapter?.steerRun("run_pi_1", "Also create a checkpoint snapshot", "queue");
          const msg: AssistantMessage = {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "tc_grep",
                name: "grep",
                arguments: { pattern: "PolicyEngine" },
              },
              {
                type: "toolCall",
                id: "tc_diff",
                name: "git_diff",
                arguments: {},
              },
            ],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: {
              input: 50,
              output: 20,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 70,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "toolUse",
            timestamp: Date.now(),
          };
          stream.push({ type: "done", reason: "toolUse", message: msg });
          return;
        }

        const replyText =
          callIdx === 2
            ? "Inspected diff with secret sk-1234567890abcdefghij123456."
            : "Applied live steering directive and created checkpoint.";
        const msg: AssistantMessage = {
          role: "assistant",
          content: [{ type: "text", text: replyText }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: {
            input: 40,
            output: 20,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 60,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        };
        stream.push({ type: "done", reason: "stop", message: msg });
      });
      return stream;
    };

    const adapter = new PiHarnessAdapter({
      providerPool: pool,
      streamFn,
      transcriptDir,
    });
    activeAdapter = adapter;

    const result = await adapter.runSession(
      makeBaseContext(async (req) => {
        seenTools.push(req.toolName);
        return { ok: true, outputJson: JSON.stringify({ ok: true, tool: req.toolName }) };
      }),
    );

    assert.equal(seenModels.includes("gpt-primary-flaky"), true);
    assert.equal(seenModels.includes("claude-backup-ok"), true);
    assert.equal(seenTools.includes("grep"), true);
    assert.equal(seenTools.includes("git_diff"), true);
    assert.match(result.summary, /live steering directive/);

    // Verify JSONL transcript was written and secrets were redacted
    const records = readTranscriptRecords(transcriptDir, "run_pi_1");
    assert.equal(records.length >= 3, true);
    assert.equal(
      records.some((r) => r.content.includes("sk-1234567890")),
      false,
    );

    // Forked child run automatically receives parent transcript history in systemPrompt
    let forkSystemPrompt = "";
    const forkAdapter = new PiHarnessAdapter({
      transcriptDir,
      streamFn: (model, context) => {
        forkSystemPrompt = JSON.stringify(context);
        const stream = createAssistantMessageEventStream();
        setImmediate(() => {
          stream.push({
            type: "done",
            reason: "stop",
            message: {
              role: "assistant",
              content: [{ type: "text", text: "Resumed from fork." }],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: {
                input: 10,
                output: 10,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 20,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              stopReason: "stop",
              timestamp: Date.now(),
            },
          });
        });
        return stream;
      },
    });

    const forkCtx = makeBaseContext(async () => ({ ok: true, outputJson: "{}" }));
    forkCtx.run.id = "run_pi_fork_2";
    forkCtx.run.parentRunId = "run_pi_1";
    await forkAdapter.runSession(forkCtx);
    assert.ok(forkSystemPrompt.includes("<forked_session_history>"));
    assert.ok(forkSystemPrompt.includes("Live Human Steering Directive"));
  } finally {
    fs.rmSync(transcriptDir, { recursive: true, force: true });
  }
});
