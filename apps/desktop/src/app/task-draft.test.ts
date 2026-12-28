import { describe, expect, it } from "vitest";
import { fillTemplate, proposedTask, taskFromText, taskInputRoute } from "./task-draft.js";

describe("chat task drafts", () => {
  it("keeps explicit scheduling commands out of chat when a task cannot be drafted", () => {
    for (const text of ["/schedule", "/SCHEDULE test", "/计划 明天开会"]) {
      expect(taskInputRoute(text, true, false)).toBe("SCHEDULE_ATTACHMENTS");
      expect(taskInputRoute(text, false, true)).toBe("ACCOUNT_UNAVAILABLE");
      expect(taskInputRoute(text, false, false)).toBe("parse");
    }
    expect(taskInputRoute("/scheduler", true, false)).toBe("chat");
    expect(taskInputRoute("explain /schedule", false, true)).toBe("chat");
    expect(taskInputRoute("Tomorrow's notes", true, false)).toBe("chat");
  });
  it("uses the local parser only for time expressions and preserves explicit unrecognized input", async () => {
    const unused = () => {
      throw new Error("unexpected call");
    };
    expect(await taskFromText("write a plan", unused)).toBeUndefined();
    const empty = async () => ({
      title: "",
      goal: "",
      kind: "",
      at: "",
      date: "",
      weekdays: [],
      monthDay: 0,
      interval: 0,
    });
    expect(await taskFromText("每天做日报", empty)).toBeUndefined();
    expect(await taskFromText("/schedule whenever possible", empty)).toEqual({
      title: "whenever possible",
      goal: "whenever possible",
      needsTime: true,
    });
    expect(await taskFromText("明天上午九点汇报", async () => false)).toBe(false);
    expect(
      await taskFromText("/计划 每周一开会", async (s) => {
        expect(s).toBe("每周一开会");
        return {
          ...(await empty()),
          title: "开会",
          goal: "开会",
          kind: "weekly",
          at: "09:15",
          weekdays: [1],
        };
      }),
    ).toMatchObject({ goal: "开会", schedule: { kind: "weekly", weekdays: [1], minute: 555 } });
  });
  it("does not evaluate template arguments or copy privileges from Pi", () => {
    expect(fillTemplate("Report $ARGUMENTS", "$& and $(id)")).toBe("Report $& and $(id)");
    const draft = {
      title: "T",
      goal: "G",
      kind: "once",
      date: "tomorrow",
      at: "12:00",
      weekdays: [],
      interval: 0,
      monthDay: 0,
      worktree: true,
      provider: "untrusted",
    };
    expect(proposedTask(draft, new Date(2026, 11, 31))).toEqual({
      title: "T",
      goal: "G",
      date: "2027-01-01T12:00",
      needsTime: true,
    });
  });
});
