import { test } from "node:test";
import assert from "node:assert/strict";
import { sections, decodePreview, encodeText, exportName } from "../src/lib/bot-workbench.ts";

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
