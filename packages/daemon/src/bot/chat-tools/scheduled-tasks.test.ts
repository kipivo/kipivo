import assert from "node:assert/strict";
import test from "node:test";
import type { BotAutomation, BotAutomationInput } from "@kipivo/protocol/domain";
import type { BotChatAutomationPort } from "./types.js";
import { testTools } from "./test-helpers.js";

test("create_scheduled_task creates a draft chat automation and respects allowScheduleCreate", async () => {
  const created: BotAutomationInput[] = [];
  const automations: BotChatAutomationPort = {
    list: () => [],
    create(input) {
      created.push(input);
      return {
        ...input,
        id: "auto_1",
        version: 1,
        digest: "a".repeat(64),
        createdAt: "2026-12-14T00:30:00Z",
        updatedAt: "2026-12-14T00:30:00Z",
        nextAt: "2026-12-15T00:00:00Z",
        status: "draft",
        reason: null,
        attempts: 0,
        consecutiveFailures: 0,
        modelProfile: "default",
        provider: "openai",
        modelId: "gpt-4o",
        fingerprint: "b".repeat(64),
      } satisfies BotAutomation;
    },
  };

  const catalog = testTools({ automations });
  const names = catalog.tools.map((t) => t.name);
  assert.ok(names.includes("list_scheduled_tasks"));
  assert.ok(names.includes("create_scheduled_task"));

  const outcome = await catalog.invoke("create_scheduled_task", {
    name: "每日北京天气",
    prompt: "查询北京今日实时天气并给出穿衣建议",
    scheduleKind: "daily",
    time: "08:00",
    timeZone: "Asia/Shanghai",
  });
  assert.equal(outcome.isError, undefined);
  const payload = JSON.parse(outcome.text);
  assert.equal(payload.ok, true);
  assert.equal(payload.status, "draft");
  assert.equal(payload.requiresUserConfirmation, true);
  const repeated = await catalog.invoke("create_scheduled_task", {
    name: "不同标题",
    prompt: "查询北京今日实时天气并给出穿衣建议",
    scheduleKind: "daily",
    time: "08:00",
    timeZone: "Asia/Shanghai",
  });
  assert.equal(repeated.isError, true);
  assert.equal(created.length, 1);
  assert.equal(created[0]?.mode, "chat");
  assert.equal(created[0]?.projectId, undefined);
  assert.deepEqual(created[0]?.schedule, {
    kind: "daily",
    time: "08:00",
    timeZone: "Asia/Shanghai",
  });

  // The content of a literal message must never be interpreted as a task.
  const message = "查询当前时间并发送给我";
  const reminder = await catalog.invoke("create_reminder", {
    name: "原话",
    message,
    intervalMinutes: 2,
  });
  assert.equal(JSON.parse(reminder.text).delivery, "message");
  assert.equal(created[1]?.prompt, message);
  assert.equal(created[1]?.delivery, "message");
  assert.equal(created[1]?.maxRuns, 1);
  const retry = await catalog.invoke("create_scheduled_task", {
    name: "Retry",
    prompt: message,
    scheduleKind: "once",
    intervalMinutes: 2,
  });
  assert.equal(retry.isError, true);
  assert.equal(created.length, 2);

  // Inside an automation run, create_scheduled_task is not exposed and cannot execute.
  const restricted = testTools({ automations, allowScheduleCreate: false });
  const available = restricted.tools.map((t) => t.name);
  assert.ok(available.includes("list_scheduled_tasks"));
  assert.ok(!available.includes("create_scheduled_task"));
  assert.ok(!available.includes("create_reminder"));
  assert.deepEqual(JSON.parse((await restricted.invoke("list_scheduled_tasks")).text), {
    ok: true,
    count: 0,
    tasks: [],
  });
  assert.match((await restricted.ask("我的提醒")) ?? "", /暂无主动任务/);
  const blocked = await restricted.invoke("create_scheduled_task", {
    name: "Loop",
    prompt: "Recurse",
    scheduleKind: "interval",
    intervalMinutes: 10,
  });
  assert.equal(blocked.isError, true);
});

test("hidden scheduling tools cannot be called through either entry point", async () => {
  const automations: BotChatAutomationPort = {
    list: () => [],
    create: () => assert.fail("unexpected scheduling side effect"),
  };
  for (const catalog of [
    testTools(),
    testTools({ automations, threadId: undefined }),
    testTools({ automations, allowScheduleCreate: false }),
  ]) {
    assert.equal(
      catalog.tools.some((t) => t.name === "create_scheduled_task"),
      false,
    );
    assert.equal(await catalog.ask("5分钟后提醒我开会"), undefined);
    assert.equal(await catalog.ask("/remind 5m hello"), undefined);
    const reminder = await catalog.invoke("create_reminder", {
      name: "Meeting",
      message: "Meeting",
      intervalMinutes: 5,
    });
    assert.equal(reminder.isError, true);
    const blocked = await catalog.invoke("create_scheduled_task", {
      name: "Meeting",
      prompt: "Meeting",
      scheduleKind: "once",
      intervalMinutes: 5,
    });
    assert.equal(blocked.isError, true);
  }
});

test("a failed local reminder draft never falls through or retries the write", async () => {
  let attempts = 0;
  const { ask } = testTools({
    locale: "zh-CN",
    automations: {
      list: () => [],
      create: () => {
        attempts++;
        throw new Error("private failure");
      },
    },
  });
  assert.match((await ask("/remind 5m 私人消息")) ?? "", /^未能保存提醒/);
  assert.match((await ask("/remind 5m 私人消息")) ?? "", /^未能保存提醒/);
  for (const q of [
    "不要执行“5分钟后提醒我开会”",
    "5分钟后提醒我开会是什么意思？",
    "2分钟后给我发个hello，这句话怎么翻译？",
    "如果我说5分钟后提醒我开会呢",
    "How do I use /remind 5m hello?",
    "\n> /remind 5m hello",
    "No crees ningún recordatorio.",
    "لا تنشئ تذكيراً",
  ])
    assert.equal(await ask(q), undefined, q);
  assert.equal(attempts, 1);
});
