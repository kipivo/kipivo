import assert from "node:assert/strict";
import type { AgentEvent } from "@kipivo/client/agent";
import { test } from "vitest";
import { activity, displayFile } from "./steps.js";

function capture() {
  const events: AgentEvent[] = [];
  return { events, steps: activity((event) => events.push(event)) };
}

test("tool progress stays correlated without exposing wire IDs, arguments or output", () => {
  const { events, steps } = capture();
  const tool = {
    type: "tool_execution_start",
    toolName: "project_edit",
    toolCallId: "private-id",
    args: { path: "src/main.ts", after: "private text" },
  };
  steps.tool(tool);
  steps.tool({ ...tool, type: "tool_execution_end", result: "private result", isError: true });
  steps.tool({ ...tool, type: "tool_execution_end", isError: false });
  assert.deepEqual(
    events,
    ["running", "failed"].map((status) => ({
      type: "step",
      step: { id: 1, kind: "edit", file: "src/main.ts", status },
    })),
  );
  assert.ok(!JSON.stringify(events).includes("private"));
});

test("only a single check with a reported exit code counts as verification", () => {
  const { events, steps } = capture();
  const command = { id: "raw", type: "command_execution", command: "/bin/zsh -lc 'pnpm test'" };
  steps.codex(command, false);
  steps.codex({ ...command, exit_code: 1, aggregated_output: "private" }, true);
  steps.codex({ ...command, id: "raw2", command: "pnpm test || true", exit_code: 0 }, true);
  steps.codex({ ...command, id: "raw3", status: "completed" }, true);
  assert.deepEqual(
    events.map((x) => x.type === "step" && [x.step.kind, x.step.status, x.step.id]),
    [
      ["check", "running", 1],
      ["check", "failed", 1],
      ["command", "succeeded", 2],
      ["check", "unknown", 3],
    ],
  );
  assert.ok(!JSON.stringify(events).includes("private"));
});

test("external tools keep only their kind and status, independent of the old channel", () => {
  const { steps, events } = capture();
  steps.acp({ sessionUpdate: "tool_call_update", toolCallId: "old", status: "completed" });
  steps.acp({ sessionUpdate: "tool_call", toolCallId: "raw", kind: "search", title: "private" });
  steps.acp({
    sessionUpdate: "tool_call_update",
    toolCallId: "raw",
    status: "completed",
    rawOutput: "private",
  });
  assert.deepEqual(
    events,
    ["running", "succeeded"].map((status) => ({
      type: "step",
      step: { kind: "search", id: 1, status },
    })),
  );
});

test("never treat a provider-supplied path as a link or display sensitive locations", () => {
  assert.equal(displayFile("./src/视图.tsx"), "src/视图.tsx");
  for (const value of [
    null,
    "",
    "/home/path",
    "C:\\dir\\file",
    "../other",
    "src/.env.local",
    "src/credentials.json",
    "id_rsa",
    "a.key",
    "src/a\nlog",
    "https://example.org",
    "raw\u202e.md",
  ])
    assert.equal(displayFile(value), undefined);
});
