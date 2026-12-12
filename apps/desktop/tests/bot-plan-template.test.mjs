import { test } from "node:test";
import assert from "node:assert/strict";
import { planTemplate } from "@kipivo/client";

test("plan time suggestions parse local bilingual examples without accepting commands", () => {
  const zone = "Asia/Shanghai";
  const workdays = planTemplate("工作日上午帮我看失败任务", zone);
  assert.deepEqual(workdays, { kind: "daily", timeZone: zone, time: "09:00", weekdaysOnly: true });
  assert.deepEqual(planTemplate("Every weekday at 09:00 check runs", zone), workdays);
  assert.equal(planTemplate("每天下午3点检查项目", zone).time, "15:00");
  assert.equal(planTemplate("每天09：30检查项目", zone).time, "09:30");
  assert.equal(planTemplate("工作日 29:15", zone), undefined);
  assert.equal(planTemplate("daily 09:99", zone), undefined);
  assert.equal(planTemplate("每天09:00自动执行命令", zone), undefined);
});

test("English and Chinese schedule descriptions produce the same local draft", () => {
  const zone = "Asia/Shanghai";
  for (const [text, time] of [
    ["工作日下午三点半检查项目", "15:30"],
    ["周一到周五上午九点十五分帮我看失败任务", "09:15"],
    ["每个工作日 ０９：０５", "09:05"],
    ["weekdays at 3:30 pm check runs", "15:30"],
    ["Monday to Friday at 12 am", "00:00"],
    ["every weekday at 12pm", "12:00"],
    ["工作日晚上十二点", "00:00"],
    ["工作日中午十二点", "12:00"],
  ])
    assert.deepEqual(
      planTemplate(text, zone),
      { kind: "daily", timeZone: zone, weekdaysOnly: true, time },
      text,
    );
  for (const [text, minutes] of [
    ["每隔两小时", 120],
    ["每半小时检查项目", 30],
    ["每三十分钟一次", 30],
    ["每小时", 60],
    ["every 2 hours check failures", 120],
    ["every hour", 60],
    ["every 30 minutes", 30],
    ["every 744 hours", 44640],
  ])
    assert.deepEqual(
      planTemplate(text, zone),
      { kind: "interval", timeZone: zone, intervalSeconds: minutes * 60 },
      text,
    );
});

test("rejects malformed, unsafe or unsupported schedule descriptions", () => {
  for (const text of [
    "每天",
    "工作日二十五点",
    "每隔小时",
    "每天十点六十分",
    "每天上午13点",
    "每天25:00",
    "每0分钟",
    "每半分钟",
    "每小时执行命令",
    "每五分钟删除项目",
    "weekdays at 3",
    "every 745 hours",
    "every day at 13 pm",
    "every 2 hours and email me",
    "every day at 3pm run tests",
    "0 1 * * *",
  ]) {
    assert.equal(planTemplate(text, "UTC"), undefined, text);
  }
  assert.equal(planTemplate("every hour", "bad/zone"), undefined);
});
