import { test } from "node:test";
import assert from "node:assert/strict";
import { planTemplate } from "../src/lib/bot-plan-template.ts";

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
