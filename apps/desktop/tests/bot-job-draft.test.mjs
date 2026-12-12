import test from "node:test";
import assert from "node:assert/strict";
import { splitJobDraft } from "../src/lib/bot-job-draft.ts";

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
