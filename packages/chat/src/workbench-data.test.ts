import type { RpcOutput } from "@kipivo/protocol";
import { expect, test } from "bun:test";
import { consolePaths } from "@kipivo/blocks/console-paths";
import {
  duplicateBotName,
  getLiveWork,
  getRunLineage,
  groupBotThreads,
  groupExecutionMessages,
  nextBotAfterDelete,
  tomorrowMorningIso,
  type ActiveRun,
} from "./workbench-data";

const createdAt = "2026-12-01T12:00:00Z";
const future = "2026-12-01T13:00:00Z";

function bot(id: string, fields?: Partial<RpcOutput["bots"]["get"]>): RpcOutput["bots"]["get"] {
  return {
    id,
    name: id,
    rolePrompt: "Review repository changes.",
    defaultProjectId: null,
    defaultExecutor: "mock",
    defaultModel: null,
    approvalMode: "ask",
    sandboxComputerId: null,
    runtimeMode: "runner_executor",
    preferredRunnerId: null,
    workspaceId: "workspace",
    createdAt,
    ...fields,
  };
}

function active(id: string, botId: string, status: ActiveRun["status"] = "running"): ActiveRun {
  return { id, botId, taskId: "task", projectId: "project", title: id, status };
}

function message(
  id: string,
  kind: RpcOutput["messages"]["list"][number]["kind"],
  cloudTurnStatus?: "queued" | "running",
): RpcOutput["messages"]["list"][number] {
  return {
    id,
    botId: "bot",
    kind,
    role: cloudTurnStatus ? "user" : "assistant",
    content: id,
    runId: null,
    approvalId: null,
    projectId: null,
    createdAt,
    cloudTurnStatus,
  };
}

function run(
  id: string,
  status: ActiveRun["status"],
  parentRunId: string | null = null,
): RpcOutput["runs"]["listWorkspace"][number] {
  return {
    ...active(id, "bot", status),
    parentRunId,
    subagentLabel: parentRunId ? "Checks" : null,
    runnerId: null,
    executor: "mock",
    model: null,
    branch: null,
    baseSha: null,
    headSha: null,
    mergedSha: null,
    feedback: null,
    summary: null,
    errorCode: null,
    createdAt,
    startedAt: null,
    finishedAt: null,
  };
}

test("limits the full-bleed shell to the workspace Bots routes", () => {
  expect(consolePaths.isBots("workspace", consolePaths.bots("workspace"))).toBe(true);
  expect(consolePaths.isBots("workspace", consolePaths.bot("workspace", "bot"))).toBe(true);
  expect(consolePaths.isBots("workspace", consolePaths.activity("workspace"))).toBe(false);
  expect(consolePaths.isBots("workspace", consolePaths.bot("other", "bot"))).toBe(false);
  expect(
    consolePaths.isBots("workspace", consolePaths.workspace("workspace") + "/bots-other"),
  ).toBe(false);
});

test("prioritizes work and pending approvals over snoozes while preserving bot list order", () => {
  const data = [
    bot("pinned", { pinnedAt: createdAt }),
    bot("working", { snoozedUntil: future }),
    bot("pending"),
    bot("snoozed", { snoozedUntil: future }),
    bot("expired", { snoozedUntil: createdAt }),
  ];
  const { groups } = groupBotThreads(
    data,
    new Map(),
    {
      runs: [active("run", "working")],
      approvals: [
        {
          id: "approval",
          workspaceId: "workspace",
          botId: "pending",
          runId: null,
          kind: "agent_question",
          payload: { target: { kind: "tool", value: "ask" } },
          status: "pending",
          expiresAt: null,
          decidedAt: null,
          decidedBy: null,
        },
      ],
    },
    "",
    Date.parse(createdAt),
  );
  expect(groups.working.map(({ id }) => id)).toEqual(["working", "pending"]);
  expect(groups.settled.map(({ id }) => id)).toEqual(["pinned", "expired"]);
  expect(groups.snoozed.map(({ id }) => id)).toEqual(["snoozed"]);
});

test("filters bots by name, project, executor, or model", () => {
  const selected = bot("Review", {
    defaultProjectId: "repo",
    defaultExecutor: "agent",
    defaultModel: "local-model",
  });
  for (const query of ["review", " KiPiVo ", " AGENT ", "local-model"]) {
    expect(
      groupBotThreads([selected, bot("other")], new Map([["repo", "Kipivo"]]), undefined, query, 0)
        .groups.settled,
    ).toEqual([selected]);
  }
});

test("groups consecutive execution rows while keeping approvals and focused history accessible", () => {
  const groups = groupExecutionMessages(
    [
      message("one", "run_card"),
      message("two", "subagent_result"),
      message("approval", "approval_card"),
      message("three", "subagent_result"),
    ],
    "two",
  );
  expect(
    groups.map(({ messages, execution, focused }) => [
      messages.map(({ id }) => id),
      execution,
      focused,
    ]),
  ).toEqual([
    [["one", "two"], true, true],
    [["approval"], false, false],
    [["three"], true, false],
  ]);
});

test("prioritizes a live turn for Stop and excludes runs awaiting review from active work", () => {
  const runs = [active("review", "bot", "awaiting_review"), active("run", "bot")];
  expect(getLiveWork([message("turn", "text", "running")], runs)).toEqual({
    count: 2,
    stop: { kind: "turn", id: "turn" },
  });
  expect(getLiveWork([], runs)).toEqual({
    count: 1,
    stop: { kind: "run", id: "run", title: "run" },
  });
  expect(getLiveWork([], runs.slice(0, 1))).toEqual({ count: 0, stop: undefined });
});

test("prefers active root runs for Git and keeps recent children and off-page active runs inspectable", () => {
  const parent = run("parent", "running");
  const child = run("subagent", "completed", parent.id);
  const orphan = run("orphan", "failed", "previous-run");
  const { current, lineage } = getRunLineage(
    [child, parent, orphan],
    [active(parent.id, "bot"), active("off-page", "bot", "queued")],
    [],
  );
  expect(current).toEqual(parent);
  expect(lineage.map(({ run: { id }, depth }) => [id, depth])).toEqual([
    ["parent", 0],
    ["subagent", 1],
    ["off-page", 0],
    ["orphan", 0],
  ]);
  expect(getRunLineage([child], [], []).current).toEqual(child);
});

test("computes bounded duplicate names, tomorrow snooze timestamps, and next bot after delete", () => {
  expect(duplicateBotName("  Release review  ", "Copy")).toBe("Release review (Copy)");
  const long = duplicateBotName("a".repeat(200), "Copy");
  expect(long.length).toBeLessThanOrEqual(200);
  expect(long.endsWith(" (Copy)")).toBe(true);

  const now = Date.parse("2026-12-02T14:30:00Z");
  const tomorrow = new Date(tomorrowMorningIso(now));
  expect(tomorrow.getTime()).toBeGreaterThan(now);
  expect(tomorrow.getHours()).toBe(9);
  expect(tomorrow.getMinutes()).toBe(0);

  const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
  expect(nextBotAfterDelete(list, "a")).toBe("b");
  expect(nextBotAfterDelete(list, "b")).toBe("c");
  expect(nextBotAfterDelete(list, "c")).toBe("b");
  expect(nextBotAfterDelete([{ id: "only" }], "only")).toBeUndefined();
});
