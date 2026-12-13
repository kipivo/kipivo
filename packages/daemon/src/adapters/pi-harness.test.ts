import { LocalFsStorage } from "@kipivo/storage";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { BudgetGuard, ProviderPool, type HarnessRunContext } from "@kipivo/core";
import { PiHarnessAdapter, readTranscriptRecords } from "./pi-harness.js";
import { ProviderRegistry } from "./provider-config.js";

function makeBaseContext(
  executeTool: HarnessRunContext["executeTool"],
  overrides: Partial<HarnessRunContext> = {},
): HarnessRunContext {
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
    signal: new AbortController().signal,
    executeTool,
    emitStreamChunk: () => {},
    ...overrides,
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

        if (callIdx === 3 || callIdx === 4) {
          assert.equal(
            activeAdapter?.steerRun("run_pi_1", `Correction ${callIdx}`, "interrupt"),
            true,
          );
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
      transcripts: new LocalFsStorage(transcriptDir),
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
    assert.match(seenPrompts[3]!, /Correction 3/);
    assert.match(seenPrompts[4]!, /Correction 4/);

    // Verify JSONL transcript was written and secrets were redacted
    const records = readTranscriptRecords(new LocalFsStorage(transcriptDir), {
      workspaceId: "ws_1",
      runId: "run_pi_1",
    });
    assert.equal(records.length >= 3, true);
    assert.equal(
      records.some((r) => r.content.includes("sk-1234567890")),
      false,
    );

    const store = new LocalFsStorage(transcriptDir);
    assert.deepEqual(
      readTranscriptRecords(store, { workspaceId: "ws_other", runId: "run_pi_1" }),
      [],
    );
    fs.appendFileSync(
      path.join(transcriptDir, "transcripts", "ws_1", "run_pi_1.jsonl"),
      '{"incomplete":',
    );
    assert.throws(() => store.readTranscriptLines("ws_1", "run_pi_1"));
    assert.deepEqual(
      readTranscriptRecords(store, { workspaceId: "ws_1", runId: "run_pi_1" }),
      records,
    );
    // Forked child run automatically receives parent transcript history in systemPrompt
    let forkSystemPrompt = "";
    const forkAdapter = new PiHarnessAdapter({
      transcripts: new LocalFsStorage(transcriptDir),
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

test("Wave 6.2/6.3 PiHarnessAdapter enforces pinned/fallback model modes and hot-swaps ProviderRegistry atomically", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-provider-hotswap-"));
  try {
    const secrets: Record<string, string> = {
      "provider.openai.api_key": "sk-openai-live",
      "provider.anthropic.api_key": "sk-anthropic-live",
    };
    const registry = new ProviderRegistry(stateDir, (key) => secrets[key]);

    // Schema validation rejects duplicate profile names and invalid URLs
    assert.throws(() =>
      registry.saveProfiles([
        { name: "dup", provider: "openai", modelId: "gpt-5-codex" },
        { name: "dup", provider: "anthropic", modelId: "claude-sonnet-4-5" },
      ]),
    );
    assert.throws(() =>
      registry.saveProfiles([
        { name: "bad-url", provider: "openai", modelId: "gpt-5-codex", baseUrl: "ftp://evil" },
      ]),
    );

    const invokedModels: string[] = [];
    let failModelId: string | null = null;

    const adapter = new PiHarnessAdapter({
      getProviderPool: () => registry.getPoolSnapshot(),
      resolveApiKeyForProfile: (profile) => registry.resolveApiKeyForProfile(profile),
      streamFn: (model) => {
        invokedModels.push(`${model.provider}/${model.id}`);
        const stream = createAssistantMessageEventStream();
        setImmediate(() => {
          if (failModelId && model.id === failModelId) {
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
                errorMessage: "Simulated model error",
                timestamp: Date.now(),
              },
            });
            return;
          }
          stream.push({
            type: "done",
            reason: "stop",
            message: {
              role: "assistant",
              content: [{ type: "text", text: `Answered by ${model.id}` }],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: {
                input: 5,
                output: 5,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 10,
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

    // 1. Pinned mode uses exact requested profile (anthropic-fallback) even though openai has higher priority
    const pinnedRes = await adapter.runSession(
      makeBaseContext(async () => ({ ok: true, outputJson: "{}" }), {
        modelProfile: "anthropic-fallback",
        modelSelectionMode: "pinned",
      }),
    );
    assert.equal(pinnedRes.resolvedProfileName, "anthropic-fallback");
    assert.equal(pinnedRes.resolvedProvider, "anthropic");
    assert.equal(pinnedRes.resolvedModelId, "claude-sonnet-4-5");
    assert.equal(invokedModels[0], "anthropic/claude-sonnet-4-5");

    // 2. Pinned mode fails explicitly without silently falling back when pinned profile errors
    failModelId = "claude-sonnet-4-5";
    await assert.rejects(
      () =>
        adapter.runSession(
          makeBaseContext(async () => ({ ok: true, outputJson: "{}" }), {
            modelProfile: "anthropic-fallback",
            modelSelectionMode: "pinned",
          }),
        ),
      /Pinned model profile "anthropic-fallback" failed/,
    );

    // 3. Fallback mode tries requested profile first, then falls back cleanly to healthy profile
    const fallbackRes = await adapter.runSession(
      makeBaseContext(async () => ({ ok: true, outputJson: "{}" }), {
        modelProfile: "anthropic-fallback",
        modelSelectionMode: "fallback",
      }),
    );
    assert.equal(fallbackRes.resolvedProfileName, "openai-primary");
    assert.equal(fallbackRes.resolvedModelId, "gpt-5-codex");

    // 4. Hot-swap ProviderRegistry: saving new profiles takes effect immediately on the next Run!
    failModelId = null;
    registry.saveProfiles([
      {
        name: "custom-fast",
        provider: "openai",
        modelId: "gpt-5-mini",
        secretKeyName: "provider.openai.api_key",
        priority: 1,
      },
    ]);
    const hotSwappedRes = await adapter.runSession(
      makeBaseContext(async () => ({ ok: true, outputJson: "{}" }), {
        modelSelectionMode: "auto",
      }),
    );
    assert.equal(hotSwappedRes.resolvedProfileName, "custom-fast");
    assert.equal(hotSwappedRes.resolvedModelId, "gpt-5-mini");

    // A model ID on another endpoint must not shadow an explicitly named profile.
    registry.saveProfiles([
      { name: "other", provider: "openai", modelId: "local", priority: 1 },
      {
        name: "local",
        provider: "openai-compatible",
        modelId: "custom-model",
        baseUrl: "http://127.0.0.1:8080/v1",
        secretKeyName: "provider.custom.local",
        priority: 10,
      },
    ]);
    secrets["provider.custom.local"] = "test";
    const local = await adapter.runSession(
      makeBaseContext(async () => ({ ok: true, outputJson: "{}" }), {
        modelProfile: "local",
        modelSelectionMode: "pinned",
      }),
    );
    assert.equal(local.resolvedProfileName, "local");
    assert.equal(local.resolvedProvider, "openai-compatible");
    assert.equal(local.resolvedModelId, "custom-model");

    // 5. Aborted signal cancels immediately without invoking model
    const aborted = new AbortController();
    aborted.abort("cancelled");
    await assert.rejects(
      () =>
        adapter.runSession(
          makeBaseContext(async () => ({ ok: true, outputJson: "{}" }), {
            signal: aborted.signal,
          }),
        ),
      /cancelled/i,
    );
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("Failover after the second turn is allowed only for a successful read", async () => {
  for (const scenario of ["read", "write", "lost receipt"]) {
    const models: string[] = [];
    const tools: string[] = [];
    const adapter = new PiHarnessAdapter({
      providerPool: new ProviderPool([
        { name: "primary", provider: "openai", modelId: "primary", priority: 1 },
        { name: "backup", provider: "openai", modelId: "backup", priority: 2 },
      ]),
      streamFn(model) {
        models.push(model.id);
        const stream = createAssistantMessageEventStream();
        const first = models.length === 1;
        const read = scenario === "read";
        setImmediate(() => {
          const msg: AssistantMessage = {
            role: "assistant",
            api: model.api,
            provider: model.provider,
            model: model.id,
            timestamp: Date.now(),
            usage: {
              input: 1,
              output: 1,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 2,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            content: first
              ? [
                  {
                    type: "toolCall",
                    id: "tc_1",
                    name: read ? "read" : "write",
                    arguments: read ? { path: "file.txt" } : { path: "file.txt", content: "once" },
                  },
                ]
              : [{ type: "text", text: "done" }],
            stopReason: first ? "toolUse" : "stop",
          };
          if (!first && model.id === "primary") {
            stream.push({
              type: "error",
              reason: "error",
              error: { ...msg, stopReason: "error", errorMessage: "429 rate limit" },
            });
          } else stream.push({ type: "done", reason: first ? "toolUse" : "stop", message: msg });
        });
        return stream;
      },
    });
    const run = adapter.runSession(
      makeBaseContext(async (req) => {
        tools.push(req.toolName);
        if (scenario === "lost receipt") throw new Error("tool timeout");
        return { ok: true, outputJson: "{}" };
      }),
    );
    if (scenario === "read") {
      assert.equal((await run).resolvedProfileName, "backup");
      assert.deepEqual(models, ["primary", "primary", "backup"]);
      assert.deepEqual(tools, ["read"]);
    } else {
      await assert.rejects(run, /429|timeout/);
      assert.ok(!models.includes("backup"));
      assert.deepEqual(tools, ["write"]);
    }
  }
});
