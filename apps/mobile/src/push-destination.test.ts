import { describe, expect, test } from "bun:test";
import { pushDestination } from "./push-destination";

const workspaceId = "0195448e-b596-7000-8000-000000000001";
const botId = "0195448e-b596-7000-8000-000000000002";
const approvalId = "0195448e-b596-7000-8000-000000000003";
const runId = "0195448e-b596-7000-8000-000000000004";
const taskId = "0195448e-b596-7000-8000-000000000005";

const approval = { type: "approval.requested", workspaceId, botId, approvalId };

describe("Expo notification destinations", () => {
  test("opens the exact approval in its workspace and Bot conversation", () => {
    expect(pushDestination(approval)).toEqual({
      pathname: "/bots/[botId]",
      params: { workspaceId, botId, approvalId },
    });
  });

  test("preserves the legacy Run review destination", () => {
    expect(pushDestination({ run_id: runId, task_id: taskId })).toEqual({
      pathname: "/runs/[runId]",
      params: { runId, taskId },
    });
  });

  test("ignores malformed approval and unknown notification payloads", () => {
    expect(pushDestination(null)).toBeUndefined();
    expect(pushDestination({ ...approval, type: "approval.other" })).toBeUndefined();
    expect(pushDestination({ ...approval, approvalId: "/sign-in" })).toBeUndefined();
    expect(pushDestination({ ...approval, botId: undefined })).toBeUndefined();
    expect(pushDestination({ ...approval, workspaceId: undefined })).toBeUndefined();
  });
});

test("opens the Bot conversation from a routine report notification", () => {
  const { approvalId: routineId, ...base } = approval;
  const report = {
    ...base,
    type: "routine_report",
    routineId,
    runId,
    messageId: taskId,
  };
  expect(pushDestination(report)).toEqual({
    pathname: "/bots/[botId]",
    params: { workspaceId: approval.workspaceId, botId: approval.botId },
  });
  expect(pushDestination({ ...report, messageId: "invalid" })).toBeUndefined();
});
