import { test } from "node:test";
import assert from "node:assert/strict";
import {
  taskBrief,
  projectChanges,
  sections,
  decodePreview,
  encodeText,
  exportName,
} from "../src/lib/bot-workbench.ts";

test("today includes overdue work, live tasks, fresh approvals and due schedules by local midnight", () => {
  const now = new Date(2026, 3, 5, 18);
  const row = (kind, hour, active = false) => ({
    kind,
    at: new Date(2026, 3, 5, hour).toISOString(),
    active,
    id: hour,
  });
  const data = sections(
    [
      row("run", 13),
      row("approval", 17),
      row("approval", 20),
      row("plans", 24),
      row("jobs", 12),
      row("automations", 23),
      row("run", -3, true),
      row("report", 16),
    ],
    now,
  );
  assert.deepEqual(
    data.approvals.map((e) => e.id),
    [20],
  );
  assert.deepEqual(
    data.todos.map((e) => e.id),
    [-3, 12, 23],
  );
  assert.deepEqual(
    data.results.map((e) => e.id),
    [13],
  );
  assert.deepEqual(
    data.activity.map((e) => e.id),
    [16, 13, -3],
  );
});
test("preview does not render binary content and exports unicode without a parent path", () => {
  assert.equal(decodePreview(encodeText("中文 🐾")), "中文 🐾");
  assert.equal(decodePreview("AAEC"), null);
  assert.equal(decodePreview("/w=="), null);
  assert.equal(exportName("../../tmp\\总结.md"), "总结.md");
  assert.equal(exportName(".."), "output.bin");
});

test("task center groups by account workspace and ignores superseded errors, expired approvals and future reviews", () => {
  const now = Date.parse("2026-08-01T12:00:00Z");
  const event = (id, kind, state, offset = 0) => ({
    id,
    kind,
    state,
    at: new Date(now + offset).toISOString(),
    workspaceId: "ws",
    botId: "a",
    taskId: "task",
  });
  const brief = taskBrief(
    [
      event("older", "run", "failed", -1),
      event("ok", "run", "succeeded"),
      { ...event("other", "run", "failed"), workspaceId: "another" },
      { ...event("live", "run", "running"), active: true, taskId: "second" },
      event("approval", "approval", "pending", 1),
      event("expired", "approval", "pending", -1),
      { ...event("due", "jobs", "active"), reviewAt: new Date(now).toISOString() },
      { ...event("later", "jobs", "active"), reviewAt: new Date(now + 1).toISOString() },
    ],
    now,
  );
  assert.deepEqual(brief.attention.map((e) => e.id).sort(), ["approval", "due", "other"]);
  assert.deepEqual(brief.working.map((e) => e.id).sort(), ["later", "live"]);
  assert.equal(brief.finished.length, 3);
});
test("project reminders compare the acknowledged revision and forget removed bindings", () => {
  const items = (revision) => [
    {
      botId: "b",
      workspaceId: "w",
      name: "Bot",
      folders: [{ id: "p", valid: true, name: "p", source: "git", revision }],
    },
  ];
  const initial = projectChanges(items("a"), {});
  assert.equal(initial.changes.length, 0);
  const changed = projectChanges(items("b"), initial.next);
  assert.equal(changed.changes.length, 1);
  assert.deepEqual(changed.next, initial.next);
  assert.deepEqual(projectChanges(items(undefined), initial.next).next, initial.next);
  assert.deepEqual(projectChanges([], changed.next).next, {});
  assert.equal(projectChanges(items("b"), { [changed.changes[0].key]: "b" }).changes.length, 0);
});

test("daily digest uses local time, catches up once, and excludes muted projects", async () => {
  const { deliveryDay, dailyBrief } = await import("../src/lib/bot-workbench.ts");
  const now = new Date(2026, 11, 13, 18, 14);
  assert.equal(deliveryDay(now, "18:15", null), undefined);
  assert.equal(deliveryDay(now, "25:00", null), undefined);
  const day = deliveryDay(now, "18:00", null);
  assert.ok(day);
  assert.equal(deliveryDay(now, "18:00", day), undefined);
  const event = {
    at: now.toISOString(),
    workspaceId: "w",
    botId: "b",
    kind: "run",
    state: "failed",
  };
  assert.deepEqual(
    dailyBrief(
      [
        { ...event, id: "x", projectId: "p" },
        { ...event, id: "y", projectId: "q" },
        { ...event, id: "z", kind: "report", projectId: "q" },
      ],
      ["p"],
      now,
    ),
    { attention: 1, working: 0, finished: 1, reports: 1 },
  );
});
test("release account restoration rejects development endpoints", async () => {
  const { allowedEndpoint } = await import("../src/lib/auth-endpoint.ts");
  assert.equal(allowedEndpoint("https://api.kipivo.com", false), true);
  for (const url of ["", "http://127.0.0.1:3001"]) {
    assert.equal(allowedEndpoint(url, false), false);
    assert.equal(allowedEndpoint(url, true), true);
  }
  assert.equal(allowedEndpoint("https://api.kipivo.com.example.org", true), false);
});
