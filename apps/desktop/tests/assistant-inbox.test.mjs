import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assistantInbox,
  assistantTarget,
  assistantFolders,
  reminderOptions,
} from "../src/lib/assistant-inbox.ts";

const now = Date.parse("2026-12-13T10:00:00Z");
const base = {
  at: new Date(now).toISOString(),
  id: "base",
  kind: "plugin",
  decision: "wait",
  via: "rule",
  subject: "Build",
  source: "ci",
  suggestion: "Review QA",
  reason: "ready",
  read: false,
};
test("event links take priority and bulk actions only cover reviewed matches", () => {
  const events = [
    base,
    { ...base, id: "approval", kind: "approval" },
    { ...base, id: "failure", kind: "failure", decision: "ask_human" },
    { ...base, id: "processing", via: "pending" },
    { ...base, id: "later", remindAt: new Date(now + 1).toISOString() },
    { ...base, id: "read", read: true },
  ];
  const all = assistantInbox(events, "inbox", "", now);
  assert.deepEqual(
    all.rows.map((e) => e.id),
    ["approval", "failure", "base", "processing"],
  );
  assert.deepEqual(all.ids, ["failure", "base"]);
  assert.deepEqual(
    all.byView.attention.map((e) => e.id),
    ["approval", "failure"],
  );
  assert.equal(assistantInbox(events, "inbox", "ｑａ", now, "base").rows[0].id, "base");
  assert.equal(assistantInbox(events, "inbox", "missing", now).ids.length, 0);
  assert.equal(assistantInbox(events, "later", "", now).rows.length, 1);
  assert.equal(assistantInbox(events, "later", "", now + 1).rows.length, 0);
  assert.deepEqual(assistantInbox(events, "history", "", now).ids, []);
  assert.deepEqual(reminderOptions(base, now + 23 * 3600000), [15]);
  assert.deepEqual(reminderOptions(events[1], now), []);
});
test("draft destination uses the linked conversation or starts fresh without expanding folder scope", () => {
  const goals = [{ id: "goal", threadId: "owned" }];
  assert.equal(assistantTarget(base, goals), "");
  assert.equal(assistantTarget({ ...base, goalId: "goal" }, goals), "owned");
  assert.equal(assistantTarget({ ...base, goalId: "goal", threadId: "worker" }, goals), "worker");
  assert.deepEqual(assistantFolders("app", ["app", "api"]), ["app"]);
  assert.deepEqual(assistantFolders("app", ["api"]), []);
  assert.deepEqual(assistantFolders("app", undefined), []);
  assert.deepEqual(assistantFolders(undefined, ["api"]), []);
});
