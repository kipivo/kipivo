import { describe, expect, test } from "vitest";
import type { Schedule } from "../../../mygo.gen";
import {
  cadence,
  changeAction,
  changeFrequency,
  editForm,
  emptySchedule,
  instantLabel,
  occurrenceNote,
} from "../schedule";

const now = Date.parse("2026-12-17T01:00:00Z");
const calendar: Schedule = {
  id: "s",
  botId: "b",
  name: "test",
  revision: 2,
  action: "local.reminder",
  timezone: "Asia/Shanghai",
  rule: {
    kind: "calendar",
    frequency: "weekly",
    weekdays: [1, 4],
    clock: "09:30",
    count: 5,
    firstMs: now + 86400000,
  },
  slots: 0,
  state: "active",
  enabled: true,
  missedPolicy: "run_once",
  prompt: "exercise",
  providerId: "",
  modelId: "",
  cronExpr: "",
  createdAt: new Date(now).toISOString(),
  updatedAt: new Date(now).toISOString(),
  nextRunAt: "2026-12-21T01:30:00Z",
};

describe("schedule edits", () => {
  test("explains charge uncertainty only after a possible dispatch", () => {
    const failed = { errorCode: "RUN_INTERRUPTED", coalesced: 0 };
    expect(occurrenceNote({ ...failed, reason: "not_admitted" })).toContain("未启动");
    expect(occurrenceNote({ ...failed, reason: "interrupted_on_restart" })).toContain("可能已计费");
  });
  test("preserves future calendar start and only carries remaining slots after the first start", () => {
    expect(editForm(calendar, now)).toMatchObject({
      at: "2026-12-18T09:00:00",
      offset: "+08:00",
      count: 5,
    });
    const later = editForm({ ...calendar, slots: 2 }, now + 7 * 86400000);
    expect(later.at).toBeUndefined();
    expect(later.count).toBe(3);
    expect(cadence(later)).toBe("每周一、四 09:30");
  });
  test("switching to once removes recurrence and end fields", () => {
    const form = changeFrequency(editForm(calendar), "once");
    expect(form.kind).toBe("once");
    for (const k of [
      "count",
      "until",
      "untilOffset",
      "frequency",
      "clock",
      "weekdays",
      "intervalSeconds",
      "monthDay",
    ]) {
      expect(form[k]).toBeUndefined();
    }
  });
  test("switching to a clock drops text and model access", () => {
    const model = { providerId: "provider", modelId: "model" };
    const prompt = changeAction(emptySchedule("UTC"), "agent.prompt", model);
    expect(prompt.tokenLimit).toBeGreaterThan(0);
    const clock = changeAction({ ...prompt, text: "test", requireSearch: true }, "local.clock");
    expect(clock.text).toBe("");
    for (const k of ["tokenLimit", "providerId", "modelId", "requireSearch"])
      expect(clock[k]).toBeUndefined();
  });
  test("labels both instants at a fall-back transition distinctly", () => {
    expect(instantLabel("2026-11-01T05:30:00Z", "America/New_York")).toBe(
      "2026-11-01 01:30:00 UTC-04:00",
    );
    expect(instantLabel("2026-11-01T06:30:00Z", "America/New_York")).toBe(
      "2026-11-01 01:30:00 UTC-05:00",
    );
  });
});
