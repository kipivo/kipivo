import { test } from "node:test";
import assert from "node:assert/strict";
import { queuedQuestion } from "../src/lib/bot-follow-up.ts";
const model = { name: "primary", modelRevision: "a".repeat(64) };
test("a follow-up requires an explicit queue action bound to this request", () => {
  for (const draft of [
    { text: "draft" },
    { text: " ", after: "request" },
    { text: "stale", after: "old" },
  ]) {
    assert.equal(queuedQuestion(draft, "request", model, [], "thread"), undefined);
  }
});
test("follow-up targets the returned thread, reviewed model and explicit scope without replaying files or search", () => {
  const folders = ["project"];
  const draft = {
    text: " follow ",
    after: "request",
    attachments: [{}],
    search: "old",
    autoRoute: true,
  };
  const next = queuedQuestion(draft, "request", model, folders, "new");
  folders.push("other");
  assert.deepEqual(next, {
    question: "follow",
    threadId: "new",
    modelProfile: model.name,
    modelRevision: model.modelRevision,
    projectIds: ["project"],
  });
  assert.deepEqual(queuedQuestion(draft, "request", model, [], "new").projectIds, []);
});
