import assert from "node:assert/strict";
import test from "node:test";
import type { HarnessRunContext } from "@kipivo/core";
import { ExternalCliAdapter } from "./external-cli-harness.js";

test("ExternalCliAdapter routes claude-code and codex-cli strictly through PolicyEngine/Runner executeTool", async () => {
  const executed: Array<{ toolName: string; cmd: string }> = [];
  const streamed: string[] = [];

  const baseCtx: HarnessRunContext = {
    run: {
      id: "run_1",
      workspaceId: "ws_1",
      taskId: "task_1",
      projectId: "proj_1",
      executionId: "exec_1",
      status: "running",
      executorMode: "cli",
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
      prompt: "Fix edge case in parser",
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
    executeTool: async (req) => {
      executed.push({ toolName: req.toolName, cmd: String(req.arguments.cmd ?? "") });
      return { ok: true, outputJson: JSON.stringify({ stdout: "patched" }) };
    },
    emitStreamChunk: (kind) => {
      streamed.push(kind);
    },
  };

  const claude = new ExternalCliAdapter({ flavor: "claude-code" });
  const claudeRes = await claude.runSession(baseCtx);
  assert.match(claudeRes.summary, /external-cli:claude-code completed/);
  assert.equal(executed[0]?.toolName, "bash");
  assert.equal(executed[0]?.cmd.startsWith("claude --print "), true);

  const codex = new ExternalCliAdapter({ flavor: "codex-cli", extraArgs: ["--full-auto"] });
  const codexRes = await codex.runSession(baseCtx);
  assert.match(codexRes.summary, /external-cli:codex-cli completed/);
  assert.equal(executed[1]?.cmd.startsWith("codex '--full-auto' exec "), true);
  assert.deepEqual(streamed, ["tool.call", "tool.result", "tool.call", "tool.result"]);
});
