import { test } from "node:test";
import assert from "node:assert/strict";
import { changeFollowUp, queuedQuestion } from "../src/lib/bot-follow-up.ts";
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

test("composer delivery cannot clear or redirect a queued follow-up before withdrawal", () => {
  const draft = { text: " 追问 " };
  const queue = changeFollowUp(draft, { type: "queue", requestId: "first" });
  const cleared = changeFollowUp(queue, { type: "edit", text: "" });
  assert.deepEqual(cleared, { text: draft.text, after: "first" });
  assert.equal(changeFollowUp(cleared, { type: "queue", requestId: "other" }), queue);
  const withdrawn = changeFollowUp(cleared, { type: "unqueue" });
  assert.deepEqual(withdrawn, draft);
  assert.equal(queuedQuestion(withdrawn, "first", model, [], "thread"), undefined);
  assert.deepEqual(changeFollowUp(withdrawn, { type: "edit", text: "" }), { text: "" });
  assert.deepEqual(changeFollowUp({ text: " " }, { type: "queue", requestId: "first" }), {
    text: " ",
  });
});
