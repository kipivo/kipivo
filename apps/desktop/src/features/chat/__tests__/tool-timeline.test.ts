import { describe, expect, it } from "vitest";
import { applyRunEventsToTimeline } from "../tool-timeline";
import type { RunEvent } from "../types";

describe("applyRunEventsToTimeline", () => {
  it("decodes the Go byte payload and isolates call IDs across runs", () => {
    const payload = btoa(
      Array.from(
        new TextEncoder().encode(
          JSON.stringify({
            callId: "same",
            toolName: "web_search",
            displaySummary: "中文",
            status: "completed",
          }),
        ),
        (b) => String.fromCharCode(b),
      ).join(""),
    );
    const event: RunEvent = {
      runId: "A",
      seq: 1,
      kind: "approval.required",
      createdAt: "",
      payload,
    };
    const rows = applyRunEventsToTimeline(
      [],
      [
        event,
        { ...event, seq: 2, kind: "tool.finished" },
        event,
        { ...event, runId: "B" },
        { ...event, payload: "!invalid" },
      ],
    );
    expect(rows.map((x) => [x.runId, x.displaySummary, x.status])).toEqual([
      ["A", "中文", "completed"],
      ["B", "中文", "waiting_approval"],
    ]);
  });

  it("preserves original request order when tools finish out of order", () => {
    const events: RunEvent[] = [
      {
        runId: "run-1",
        seq: 2,
        kind: "tool.requested",
        payload: {
          callId: "c1",
          toolName: "web_search",
          capability: "web_search",
          displaySummary: "first query",
        },
        createdAt: "2026-12-15T00:00:00Z",
      },
      {
        runId: "run-1",
        seq: 3,
        kind: "tool.requested",
        payload: {
          callId: "c2",
          toolName: "fetch_content",
          capability: "fetch_content",
          displaySummary: "https://example.com/b",
          destination: "example.com",
        },
        createdAt: "2026-12-15T00:00:01Z",
      },
      {
        runId: "run-1",
        seq: 4,
        kind: "tool.finished",
        payload: {
          callId: "c2",
          toolName: "fetch_content",
          status: "completed",
          content: "excerpt B",
          sources: [{ id: "s2", title: "Example B", url: "https://example.com/b" }],
        },
        createdAt: "2026-12-15T00:00:02Z",
      },
      {
        runId: "run-1",
        seq: 5,
        kind: "approval.required",
        payload: {
          callId: "c1",
          toolName: "web_search",
          capability: "web_search",
          displaySummary: "first query",
          suggestedCapabilities: ["web_search", "fetch_content"],
        },
        createdAt: "2026-12-15T00:00:03Z",
      },
    ];

    const timeline = applyRunEventsToTimeline([], events);
    expect(timeline.map((item) => item.callId)).toEqual(["c1", "c2"]);
    expect(timeline[0]).toMatchObject({
      callId: "c1",
      status: "waiting_approval",
      suggestedCapabilities: ["web_search", "fetch_content"],
    });
    expect(timeline[1]).toMatchObject({
      callId: "c2",
      status: "completed",
      sources: [{ id: "s2", title: "Example B", url: "https://example.com/b" }],
    });
  });

  it("keeps an expired handoff terminal during replay", () => {
    const event = {
      runId: "parent",
      seq: 3,
      kind: "tool.finished" as const,
      createdAt: "2026-12-15T00:00:00Z",
      payload: { callId: "c1", toolName: "delegate_bot_peer", status: "expired" },
    };
    const items = applyRunEventsToTimeline(
      [],
      [event, { ...event, seq: 2, kind: "approval.required" }],
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.status).toBe("expired");
  });

  it("handles denied tool calls and clears pending approval state", () => {
    const step1 = applyRunEventsToTimeline(
      [],
      [
        {
          runId: "run-1",
          seq: 2,
          kind: "approval.required",
          payload: JSON.stringify({
            callId: "c1",
            toolName: "web_search",
            capability: "web_search",
            displaySummary: "blocked query",
            suggestedCapabilities: ["web_search"],
          }),
          createdAt: "2026-12-15T00:00:00Z",
        },
      ],
    );
    expect(step1[0]?.status).toBe("waiting_approval");

    const step2 = applyRunEventsToTimeline(step1, [
      {
        runId: "run-1",
        seq: 3,
        kind: "tool.finished",
        payload: {
          callId: "c1",
          toolName: "web_search",
          status: "denied",
          errorCode: "TOOL_DENIED",
        },
        createdAt: "2026-12-15T00:00:01Z",
      },
    ]);
    expect(step2[0]).toMatchObject({
      callId: "c1",
      status: "denied",
      errorCode: "TOOL_DENIED",
    });
    expect(step2[0]?.suggestedCapabilities).toBeUndefined();
  });
});

it("retains parallel model provenance, cancellation and cost across replay", () => {
  const ev = (id: string, seq: number, extra?: object): RunEvent => ({
    kind: extra ? "tool.finished" : "tool.requested",
    runId: "r",
    seq,
    createdAt: "",
    payload: {
      toolName: "model_work",
      callId: id,
      displaySummary: "任务",
      destination: "p:model",
      needs: [1, 2],
      ...extra,
    },
  });
  const rows = [
    ev("a", 1),
    ev("b", 2),
    ev("b", 3, { status: "completed", durationMs: 45, cost: 0.012, tokens: 22 }),
    ev("a", 4, { status: "failed", errorCode: "RUN_CANCELLED" }),
  ];
  const items = applyRunEventsToTimeline([], rows);
  expect(items).toMatchObject([
    { callId: "a", errorCode: "RUN_CANCELLED" },
    { callId: "b", destination: "p:model", needs: [1, 2], durationMs: 45, cost: 0.012, tokens: 22 },
  ]);
  expect(applyRunEventsToTimeline(items, rows)).toEqual(items);
});
