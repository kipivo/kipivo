import { expect, test } from "bun:test";
import { finishDraft, putDraft } from "../src/offline-queue";

test("keeps unsent drafts and partial dispatch IDs until confirmed submission", () => {
  const dispatch = { title: "Fix a bug", text: "Use the fixture", taskId: "prior-task" };
  const feedback = { title: "", text: "Check another case", runId: "review-run" };
  const queue = putDraft(putDraft({}, "dispatch", dispatch), "feedback", feedback);
  expect(JSON.parse(JSON.stringify(queue))).toEqual({ dispatch, feedback });
  expect(finishDraft(queue, "dispatch", { ...dispatch, text: "stale" })).toBe(queue);
  expect(finishDraft(queue, "dispatch", dispatch)).toEqual({ feedback });
  expect(putDraft(queue, "dispatch", { title: "", text: "" })).toEqual({ feedback });
});

test("bounds retained drafts and preserves the latest edit", () => {
  let queue = {};
  for (let i = 0; i < 30; i++)
    queue = putDraft(queue, "draft-" + i, { title: "Task", text: String(i) });
  expect(Object.keys(queue)).toHaveLength(24);
  queue = putDraft(queue, "draft-6", { title: "Updated", text: "keep" });
  queue = putDraft(queue, "new", { title: "New", text: "draft" });
  expect(Object.keys(queue)).toHaveLength(24);
  expect(queue).toHaveProperty("draft-6");
  expect(queue).not.toHaveProperty("draft-7");
});
