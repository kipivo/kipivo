import assert from "node:assert/strict";
import test from "node:test";
import type { BotJob, BotJobStep } from "@kipivo/protocol/domain";
import { jobBoard, jobReport } from "./bot-job-board.js";

const now = Date.parse("2026-12-13T01:00:00Z");
const step = (id: string, status: BotJobStep["status"], dependsOn: string[] = []): BotJobStep => ({
  id,
  botName: "Helper",
  botId: "bot",
  workspaceId: "workspace",
  kind: "review",
  prompt: "private instruction",
  dependsOn,
  status,
  environment: "local",
  modelProfile: "demo",
  provider: "test",
  modelId: "demo",
  fingerprint: "redacted",
  reason: null,
  attempts: [],
  retryBlocked: false,
  merged: false,
});
function job(id: string, status: BotJob["status"], steps: BotJobStep[]): BotJob {
  const at = new Date(now).toISOString();
  return {
    id,
    workspaceId: "workspace",
    botId: "bot",
    title: id,
    status,
    steps,
    doneWhen: "private criteria",
    reviewAt: null,
    parallelism: 2,
    version: 1,
    digest: "test",
    createdAt: at,
    updatedAt: at,
    notes: [],
    events: [],
  };
}

test("the board separates due reviews, approvals, drafts and closed goals without duplicating or leaking prompts", () => {
  const due = {
    ...job("due", "active", [step("a", "running")]),
    reviewAt: new Date(now).toISOString(),
  };
  const all = [
    due,
    job("approval", "active", [step("b", "awaiting_approval")]),
    job("draft", "draft", [step("c", "queued")]),
    job("active", "active", [step("d", "running")]),
    job("closed", "completed", [step("e", "accepted")]),
  ];
  const lanes = jobBoard(all, now);
  assert.deepEqual(
    lanes.map((l) => l.jobs.map((j) => j.id)),
    [["draft"], ["active"], ["due", "approval"], ["closed"]],
  );
  assert.equal(jobReport(all[1]!, now).next, "approval");
  assert.equal(jobReport({ ...due, status: "completed" }, now).due, false);
  assert.doesNotMatch(JSON.stringify(lanes), /private/);
});

test("reports keep unmet dependencies separate from review and final acceptance", () => {
  const input = job("g", "blocked", [
    step("a", "succeeded"),
    step("b", "review_ready"),
    step("c", "queued", ["a", "b"]),
  ]);
  const report = jobReport(input, now);
  assert.equal(report.percent, 33);
  assert.equal(report.next, "review");
  assert.equal(report.focus, "b");
  assert.deepEqual(report.ready, []);
  assert.deepEqual(report.steps[2]?.waitingFor, ["b"]);
  assert.doesNotMatch(JSON.stringify(report), /private/);
  input.steps[1]!.status = "accepted";
  input.status = "paused";
  const paused = jobReport(input, now);
  assert.equal(paused.steps[0]?.editable, false);
  assert.equal(paused.steps[2]?.editable, true);
  assert.deepEqual(paused.ready, ["c"]);
  input.steps[2]!.status = "succeeded";
  input.status = "verifying";
  const verify = jobReport(input, now);
  assert.equal(verify.percent, 100);
  assert.equal(verify.next, "verify");
  assert.equal(verify.lane, "attention");
});
