import type { KipivoClient } from "@kipivo/client/react";
import type { RpcOutput } from "@kipivo/protocol";
import { QueryClient } from "@tanstack/react-query";
import { expect, mock, test } from "bun:test";
import { approvalDecision, type Approval } from "./decision";
import {
  cacheSentMessage,
  conversationOptions,
  defaultRunTab,
  groupMobileBots,
  newestMessages,
} from "./messages";

type Message = RpcOutput["messages"]["list"][number];

const botId = "0195448e-b596-7000-8000-000000000001";

function message(id: number, approvalId: string | null = null): Message {
  return {
    id: `0195448e-b596-7000-8000-${String(id).padStart(12, "0")}`,
    botId,
    role: approvalId ? "system" : "user",
    kind: approvalId ? "approval_card" : "text",
    content: approvalId ? "" : `Message ${id}`,
    runId: null,
    projectId: null,
    approvalId,
    createdAt: "2026-11-29T00:00:00.000Z",
  };
}

const truncatedMerge = {
  status: "pending",
  kind: "merge_diff",
  payload: { headSha: "a".repeat(40), requiresTruncationConfirmation: true },
} as Approval;

test("requires explicit confirmation for a truncated merge or allow-list approval", () => {
  expect(approvalDecision(truncatedMerge, "approve", false)).toBeUndefined();
  expect(approvalDecision(truncatedMerge, "approve", true)).toEqual({
    decision: "approve",
    confirmTruncated: true,
  });
  expect(approvalDecision(truncatedMerge, "allow", false)).toBeUndefined();
  expect(approvalDecision(truncatedMerge, "allow", true)).toEqual({
    decision: "approve",
    addAllow: true,
    confirmTruncated: true,
  });
  expect(
    approvalDecision({ ...truncatedMerge, payload: {} as Approval["payload"] }, "approve", true),
  ).toBeUndefined();
});

test("keeping a local branch requires the same head and truncated-diff confirmation", () => {
  expect(approvalDecision(truncatedMerge, "keep_branch", false)).toBeUndefined();
  expect(approvalDecision(truncatedMerge, "keep_branch", true)).toEqual({
    decision: "approve",
    deliveryMode: "keep_branch",
    confirmTruncated: true,
  });
  expect(
    approvalDecision({ ...truncatedMerge, kind: "shell_command" }, "keep_branch", true),
  ).toBeUndefined();
  expect(
    approvalDecision(
      { ...truncatedMerge, payload: {} as Approval["payload"] },
      "keep_branch",
      true,
    ),
  ).toBeUndefined();
});

test("rejection carries trimmed feedback without merge or allow confirmation fields", () => {
  expect(approvalDecision(truncatedMerge, "reject", false, " revise ")).toBeUndefined();
  expect(approvalDecision(truncatedMerge, "reject", true, " revise ")).toEqual({
    decision: "reject",
    feedback: "revise",
  });
  expect(
    approvalDecision({ ...truncatedMerge, status: "expired" }, "reject", true),
  ).toBeUndefined();
});

test("loads earlier pages using the oldest message before rendering newest first", async () => {
  const earlier = [message(1), message(2)];
  const latest = [message(3), message(4)];
  const list = mock(async ({ before }: { botId: string; before?: string }) =>
    before ? earlier : latest,
  );
  const client = { rpc: { messages: { list } } } as unknown as KipivoClient;
  const cache = new QueryClient();
  const history = await cache.fetchInfiniteQuery({
    ...conversationOptions(client, "workspace", botId),
    pages: 2,
  });
  expect(list.mock.calls.map(([input]) => input)).toEqual([
    { botId, before: undefined },
    { botId, before: latest[0]!.id },
  ]);
  expect(newestMessages(history.pages)).toEqual([...earlier, ...latest].reverse());
});

test("suppresses only the approval shown in the focused card", () => {
  const focused = message(2, "focused");
  const otherApproval = message(3, "other");
  const normal = message(1);
  expect(newestMessages([[otherApproval], [normal, focused]], "focused")).toEqual([
    otherApproval,
    normal,
  ]);
});

test("adds confirmed sends in order and does not duplicate messages already received via SSE", () => {
  const history = {
    pages: [[message(3), message(5)], [message(1)]],
    pageParams: [undefined, "older"],
  };
  expect(cacheSentMessage(history, message(5))).toBe(history);
  expect(cacheSentMessage(history, message(1))).toBe(history);
  expect(cacheSentMessage(history, message(4))).toEqual({
    ...history,
    pages: [[message(3), message(4), message(5)], [message(1)]],
  });
});

test("groups mobile bots into working, settled, and snoozed sections with search filtering", () => {
  const now = Date.parse("2026-12-02T10:00:00.000Z");
  const makeBot = (id: string, extra?: Partial<RpcOutput["bots"]["list"][number]>) => ({
    id,
    workspaceId: "ws",
    name: id,
    rolePrompt: "Help",
    defaultProjectId: null,
    defaultExecutor: "codex",
    defaultModel: null,
    approvalMode: "ask" as const,
    sandboxComputerId: null,
    runtimeMode: "runner_executor" as const,
    preferredRunnerId: null,
    createdAt: "2026-12-02T09:00:00.000Z",
    ...extra,
  });
  const { groups } = groupMobileBots(
    [
      makeBot("active-bot", { defaultProjectId: "p1" }),
      makeBot("snoozed-bot", { snoozedUntil: "2026-12-02T12:00:00.000Z" }),
      makeBot("idle-bot", { defaultModel: "gpt-5" }),
    ],
    new Map([["p1", "kipivo"]]),
    {
      runs: [
        {
          id: "r1",
          taskId: "t1",
          projectId: "p1",
          botId: "active-bot",
          status: "running",
          title: "Run",
        },
      ],
      approvals: [],
    },
    "",
    now,
  );
  expect(groups.working.map(({ id }) => id)).toEqual(["active-bot"]);
  expect(groups.settled.map(({ id }) => id)).toEqual(["idle-bot"]);
  expect(groups.snoozed.map(({ id }) => id)).toEqual(["snoozed-bot"]);
  expect(
    groupMobileBots(
      [makeBot("idle-bot", { defaultModel: "gpt-5" })],
      new Map(),
      undefined,
      "GPT",
      now,
    ).groups.settled.length,
  ).toBe(1);
});

test("picks timeline while a run is actively executing and review once ready or diff-focused", () => {
  expect(defaultRunTab("running", false)).toBe("timeline");
  expect(defaultRunTab("running", true)).toBe("review");
  expect(defaultRunTab("awaiting_review", false)).toBe("review");
  expect(defaultRunTab("completed", false)).toBe("review");
});
