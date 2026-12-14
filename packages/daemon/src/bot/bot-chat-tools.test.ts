import assert from "node:assert/strict";
import { answerChatShortcut } from "./bot-chat-shortcuts.js";
import test from "node:test";
import type { ToolCall } from "@earendil-works/pi-ai";
import type { BotAutomation, BotAutomationInput } from "@kipivo/protocol/domain";
import {
  botChatTools,
  executeBotChatTool,
  type BotChatAutomationPort,
  type BotChatToolContext,
} from "./bot-chat-tools.js";

function call(name: string, args: ToolCall["arguments"] = {}): ToolCall {
  return { type: "toolCall", id: `call_${name}`, name, arguments: args };
}

function baseContext(overrides: Partial<BotChatToolContext> = {}): BotChatToolContext {
  return {
    workspaceId: "ws_1",
    botId: "bot_1",
    threadId: "thread_1",
    allowPendingThread: false,
    allowScheduleCreate: true,
    nowMs: () => Date.parse("2026-12-14T00:30:00Z"),
    ...overrides,
  };
}

test("get_current_time formats requested time zone and rejects invalid zone", async () => {
  const ctx = baseContext();
  const ok = await executeBotChatTool(
    call("get_current_time", { timeZone: "Asia/Shanghai" }),
    ctx,
    AbortSignal.timeout(2000),
  );
  assert.equal(ok.isError, undefined);
  const parsed = JSON.parse(ok.text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.date, "2026-12-14");
  assert.equal(parsed.time, "08:30:00");

  const bad = await executeBotChatTool(
    call("get_current_time", { timeZone: "Mars/Olympus" }),
    ctx,
    AbortSignal.timeout(2000),
  );
  assert.equal(bad.isError, true);
});

test("get_weather resolves city geocoding and forecast via Open-Meteo", async () => {
  const urls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("geocoding-api.open-meteo.com")) {
      return Response.json({
        results: [
          {
            name: "北京",
            admin1: "北京市",
            country: "中国",
            latitude: 39.9075,
            longitude: 116.39723,
            timezone: "Asia/Shanghai",
          },
        ],
      });
    }
    return Response.json({
      timezone: "Asia/Shanghai",
      current: {
        time: "2026-12-14T08:30",
        temperature_2m: -1.5,
        apparent_temperature: -5.2,
        relative_humidity_2m: 38,
        precipitation: 0,
        weather_code: 0,
        wind_speed_10m: 12.4,
      },
      daily: {
        time: ["2026-12-14", "2026-12-15"],
        weather_code: [0, 2],
        temperature_2m_min: [-6, -5],
        temperature_2m_max: [4, 5],
        precipitation_probability_max: [0, 10],
      },
    });
  };
  const ctx = baseContext({ fetchImpl });
  const result = await executeBotChatTool(
    call("get_weather", { location: "北京", days: 2 }),
    ctx,
    AbortSignal.timeout(2000),
  );
  assert.equal(result.isError, undefined);
  assert.equal(urls.length, 2);
  const data = JSON.parse(result.text);
  assert.equal(data.ok, true);
  assert.equal(data.location.name, "北京");
  assert.equal(data.current.conditionZh, "晴");
  assert.equal(data.current.temperatureC, -1.5);
  assert.equal(data.daily.length, 2);
  assert.equal(data.daily[1].conditionZh, "局部多云");
  for (const question of [
    "查询北京的天气",
    "查下北京今天的天气",
    "查下今天的北京的天气",
    "北京天气怎么样？",
  ]) {
    const answer = await answerChatShortcut(question, ctx, AbortSignal.timeout(2000));
    assert.match(answer ?? "", /北京天气/);
    assert.match(answer ?? "", /-1.5 °C/);
    assert.match(answer ?? "", /Open-Meteo/);
    assert.equal(new URL(urls.at(-2)!).searchParams.get("name"), "北京");
  }
  const count = urls.length;
  for (const text of ["检查项目里的天气代码", "你能解释天气 API 吗", "现在几点了？ 不要联网"]) {
    assert.equal(await answerChatShortcut(text, ctx, AbortSignal.timeout(2000)), undefined);
  }
  assert.equal(urls.length, count);
  const failed = await answerChatShortcut(
    "北京天气",
    baseContext({ fetchImpl: async () => new Response(null, { status: 503 }) }),
    AbortSignal.timeout(2000),
  );
  assert.match(failed ?? "", /稍后重试/);
});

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

  const ctx = baseContext({ automations });
  const names = botChatTools(ctx).map((t) => t.name);
  assert.deepEqual(names, [
    "get_current_time",
    "get_weather",
    "list_scheduled_tasks",
    "create_scheduled_task",
  ]);

  const outcome = await executeBotChatTool(
    call("create_scheduled_task", {
      name: "每日北京天气",
      prompt: "查询北京今日实时天气并给出穿衣建议",
      scheduleKind: "daily",
      time: "08:00",
      timeZone: "Asia/Shanghai",
    }),
    ctx,
    AbortSignal.timeout(2000),
  );
  assert.equal(outcome.isError, undefined);
  const payload = JSON.parse(outcome.text);
  assert.equal(payload.ok, true);
  assert.equal(payload.status, "draft");
  assert.equal(payload.requiresUserConfirmation, true);
  assert.equal(created.length, 1);
  assert.equal(created[0]?.mode, "chat");
  assert.equal(created[0]?.projectId, undefined);
  assert.deepEqual(created[0]?.schedule, {
    kind: "daily",
    time: "08:00",
    timeZone: "Asia/Shanghai",
  });

  // Inside an automation run, create_scheduled_task is not exposed and cannot execute.
  const restricted = baseContext({ automations, allowScheduleCreate: false });
  assert.deepEqual(
    botChatTools(restricted).map((t) => t.name),
    ["get_current_time", "get_weather", "list_scheduled_tasks"],
  );
  const blocked = await executeBotChatTool(
    call("create_scheduled_task", {
      name: "Loop",
      prompt: "Recurse",
      scheduleKind: "interval",
      intervalMinutes: 10,
    }),
    restricted,
    AbortSignal.timeout(2000),
  );
  assert.equal(blocked.isError, true);
});
