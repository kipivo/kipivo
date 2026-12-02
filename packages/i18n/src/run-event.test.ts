import { expect, test } from "bun:test";
import type { RpcOutput } from "@kipivo/protocol";
import { describeRunEvent, runTimelineCopy } from "./index";

type RunEvent = RpcOutput["listEvents"][number];
const event = (seq: number, kind: string, payload: RunEvent["payload"]): RunEvent => ({
  seq,
  kind,
  payload,
});

test("presents structured tool, file, and legacy check output", () => {
  const tool = describeRunEvent(
    event(1, "tool.completed", {
      toolCallId: "call-1",
      title: "Format file",
      status: "completed",
      detail: "Output\nDone",
    }),
    "zh",
  );
  expect(tool).toMatchObject({
    label: "工具已完成",
    detail: "Format file",
    status: "completed",
    output: "Output\nDone",
    category: "tool",
  });
  expect(
    describeRunEvent(event(2, "file.changed", { path: "docs/a.md", operation: "added" })),
  ).toMatchObject({ detail: "docs/a.md", status: "added", category: "file" });
  expect(
    describeRunEvent(event(3, "check.completed", { name: "build", status: "timeout" })),
  ).toMatchObject({ detail: "build", check: "timeout", category: "check" });
  expect(describeRunEvent(event(4, "executor.completed", { summary: "Done" }))).toMatchObject({
    output: "Done",
    category: "system",
  });
  expect(describeRunEvent(event(5, "unknown.event", { custom: 1 })).output).toBe('{"custom":1}');
});

test("assembles incremental text without crossing event kinds or sequence gaps", () => {
  expect(
    runTimelineCopy([
      event(1, "agent.message", { text: "Read" }),
      event(2, "agent.message", { text: "y to review" }),
      event(3, "agent.thought", { text: "Checking" }),
      event(4, "tool.started", { toolCallId: "call-1" }),
      event(5, "agent.thought", { text: "Results " }),
      event(7, "agent.thought", { text: "are here" }),
    ]),
  ).toMatchObject([
    { seq: 1, output: "Ready to review", category: "agent" },
    { seq: 3, output: "Checking", category: "thought" },
    { seq: 4, detail: "call-1", category: "tool" },
    { seq: 5, output: "Results ", category: "thought" },
    { seq: 7, output: "are here", category: "thought" },
  ]);
});
