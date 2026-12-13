import test from "node:test";
import assert from "node:assert/strict";
import { assignWorkers, splitJobDraft } from "../src/lib/bot-job-draft.ts";

test("goal breakdown preserves order and refuses cross-workspace or remote file targets", () => {
  const bot = {
    id: "a",
    workspaceId: "w",
    environment: "local",
    folders: [
      { id: "foreign", workspaceId: "other", access: "write" },
      { id: "docs", workspaceId: "w", access: "read" },
      { id: "code", workspaceId: "w", access: "write" },
    ],
  };
  const steps = splitJobDraft("1. First\n\n- Second", bot, true);
  assert.deepEqual(
    steps.map((s) => s.dependsOn),
    [[], ["s1"]],
  );
  assert.deepEqual(
    steps.map((s) => s.prompt),
    ["First", "Second"],
  );
  assert.ok(steps.every((s) => s.projectId === "code" && s.kind === "run"));
  const reviews = splitJobDraft("First\nSecond", { ...bot, environment: "remote" }, false);
  assert.ok(reviews.every((s) => !s.projectId && s.kind === "review" && !s.dependsOn.length));
});

test("worker assignment rotates selected folders and leaves review sharing off", () => {
  const selected = [
    { botId: "a", projectId: "one" },
    { botId: "b", projectId: "two" },
  ];
  const steps = assignWorkers("one\n\ntwo\nthree", selected, "c", "verify");
  assert.deepEqual(
    steps.map((s) => s.botId),
    ["a", "b", "a", "c"],
  );
  assert.deepEqual(steps.at(-1).dependsOn, ["s1", "s2", "s3"]);
  assert.ok(!steps.at(-1).includeChecks && !steps.at(-1).projectId);
  assert.deepEqual(assignWorkers("step", [], "c", "verify"), []);
  assert.deepEqual(assignWorkers("step\n".repeat(24), selected, "c", "verify"), []);
});
