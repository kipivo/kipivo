import test from "node:test";
import assert from "node:assert/strict";
import { automationTemplate } from "./bot-plan-template.js";

test("extracts one leading time, preserving the actual task", () => {
  assert.deepEqual(
    automationTemplate(
      "请帮我创建一个定时任务：每个工作日下午三点半，检查 CI 并汇总",
      "Asia/Shanghai",
    ),
    {
      name: "检查 CI 并汇总",
      prompt: "检查 CI 并汇总",
      time: "每个工作日下午三点半",
      schedule: { kind: "daily", time: "15:30", weekdaysOnly: true, timeZone: "Asia/Shanghai" },
    },
  );
  assert.equal(automationTemplate("Every 30 minutes check Runs", "UTC")?.prompt, "check Runs");
  assert.equal(
    automationTemplate("Every weekday at 9:00 am, Review src/Index.ts", "UTC")?.prompt,
    "Review src/Index.ts",
  );
  assert.equal(automationTemplate("每隔半小时检查一下项目", "UTC")?.prompt, "检查一下项目");
  for (const text of [
    "每分钟",
    "每天99:00 测试",
    "每小时或每天检查",
    "daily at 12:345 do this",
    "every hour and every minute test",
    "every hourglass check",
  ])
    assert.equal(automationTemplate(text, "UTC"), undefined);
  assert.equal(automationTemplate("每天09:00检查", "Bad/Zone"), undefined);
});
