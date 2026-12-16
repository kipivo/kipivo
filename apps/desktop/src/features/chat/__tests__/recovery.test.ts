import { expect, test } from "vitest";
import { appendRunText, contiguousCursor } from "../useRunSubscription";
import { prepareIntent } from "../intent";
import type { ConversationSnapshot, RunEvent } from "../types";
import { usageLabel } from "../usage";

for (const intent of ["send", "edit_send", "regenerate"] as const) {
  test(intent + " preserves an ambiguous acknowledgment but separates changed inputs", () => {
    const input = {
      conversationId: "a",
      intent,
      providerId: "p",
      modelId: "m",
      expectedRevision: 1,
      content: "draft",
    };
    const first = prepareIntent(undefined, input);
    expect(prepareIntent(first, { ...input, expectedRevision: 2 })).toBe(first);
    for (const change of [
      { providerId: "other" },
      { tokenLimit: 4200 },
      { work: { mode: "compare", targets: [{ providerId: "p", modelId: "m" }] } },
      { modelId: "other" },
      { conversationId: "b" },
      { targetMessageId: "other" },
      { webScope: "web" as const },
    ]) {
      expect(prepareIntent(first, { ...input, ...change }).clientRequestId).not.toBe(
        first.clientRequestId,
      );
    }
  });
}
function event(seq: number, runId = "a"): RunEvent {
  return { seq, runId, createdAt: "", kind: "run.usage", payload: { input: 11, output: 5 } };
}
test("a gap cannot advance the contiguous cursor", () => {
  expect(
    contiguousCursor(12, [event(13), event(14), event(14), event(15), event(17, "b")], "a"),
  ).toBe(15);
  expect(contiguousCursor(15, [event(17)], "a")).toBeNull();
  expect(contiguousCursor(15, [event(16), event(17)], "a")).toBe(17);
});
test("usage survives replay without counting a sibling or duplicate", () => {
  expect(usageLabel([event(1), event(1), event(2), event(3, "b")], "a")).toBe(
    "Token 22 入 / 10 出",
  );
  expect(usageLabel([event(1)], "c")).toBe("");
});
test("usage distinguishes a missing step or field from reported zero", () => {
  const missing = { ...event(1), payload: { step: 1 } };
  expect(usageLabel([missing], "a")).toBe("");
  expect(usageLabel([missing, event(2)], "a")).toBe("部分用量 · Token 11 入 / 5 出");
  expect(usageLabel([{ ...event(1), payload: { input: 0 } }], "a")).toBe(
    "部分用量 · Token 0 入 / — 出",
  );
});

test("summary usage is counted once, including unsuccessful attempts", () => {
  const summary = {
    ...event(1),
    payload: { summary: true, applied: true, input: 31, output: 8, step: 0 },
  };
  expect(usageLabel([summary, summary, event(2)], "a")).toBe("已生成摘要 · Token 42 入 / 13 出");
  expect(
    usageLabel([{ ...summary, payload: { summary: true, applied: false } }, event(2)], "a"),
  ).toBe("摘要未采用 · 部分用量 · Token 11 入 / 5 出");
});

test("only a contiguous text page for the selected pending answer is incremental", () => {
  const base: ConversationSnapshot = {
    id: "thread",
    title: "",
    botId: "bot",
    selectionRevision: 1,
    cursorSeq: 5,
    activeLeafMessageId: "reply",
    siblings: [],
    activeRun: {
      id: "a",
      conversationId: "thread",
      status: "running",
      lastSeq: 5,
      inputMessageId: "ask",
      providerId: "demo",
      modelId: "demo",
    },
    selectedPath: [
      {
        id: "reply",
        conversationId: "thread",
        role: "assistant",
        completionState: "pending",
        position: 2,
        producingRunId: "a",
        createdAt: "",
        parts: [{ messageId: "reply", ordinal: 0, kind: "text", content: "a" }],
      },
    ],
  };
  const delta = (seq: number, messageId = "reply"): RunEvent => ({
    ...event(seq),
    kind: "message.appended",
    payload: btoa(JSON.stringify({ messageId, delta: "b" })),
  });
  const next = appendRunText(base, [delta(5), delta(6), delta(6), delta(7)]);
  expect(next?.cursorSeq).toBe(7);
  expect(next?.activeRun?.lastSeq).toBe(7);
  expect(next?.selectedPath[0]?.parts.map((p) => [p.content, p.ordinal])).toEqual([
    ["a", 0],
    ["b", 1],
    ["b", 2],
  ]);
  expect(base.selectedPath[0]?.parts).toHaveLength(1);
  for (const events of [
    [delta(7)],
    [delta(6, "other")],
    [event(6)],
    [delta(6), delta(8)],
    [{ ...delta(6), payload: "bad" }],
  ]) {
    expect(appendRunText(base, events)).toBeNull();
  }
  expect(appendRunText({ ...base, activeLeafMessageId: "other" }, [delta(6)])).toBeNull();
  expect(appendRunText({ ...base, selectedPath: [] }, [delta(6)])).toBeNull();
});
