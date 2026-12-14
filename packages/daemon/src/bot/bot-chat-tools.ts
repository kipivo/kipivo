import type { Tool, ToolCall } from "@earendil-works/pi-ai";
import { redactSecrets } from "@kipivo/core";
import { exchangeRateTool, lookupExchangeRate } from "./bot-exchange-rate.js";
import {
  BotPlanScheduleSchema,
  type BotAutomation,
  type BotAutomationInput,
} from "@kipivo/protocol/domain";

export interface BotChatAutomationPort {
  list(scope: { workspaceId: string; botId: string }): BotAutomation[];
  create(input: BotAutomationInput, options?: { allowPendingThread?: boolean }): BotAutomation;
}

export interface BotChatToolContext {
  workspaceId: string;
  botId: string;
  threadId?: string;
  allowPendingThread?: boolean;
  allowScheduleCreate: boolean;
  automations?: BotChatAutomationPort;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

export interface BotChatToolOutcome {
  text: string;
  isError?: boolean;
}

const WMO_WEATHER_CODES: Record<number, { zh: string; en: string }> = {
  0: { zh: "晴", en: "Clear sky" },
  1: { zh: "大部晴朗", en: "Mainly clear" },
  2: { zh: "局部多云", en: "Partly cloudy" },
  3: { zh: "阴", en: "Overcast" },
  45: { zh: "雾", en: "Fog" },
  48: { zh: "冻雾", en: "Depositing rime fog" },
  51: { zh: "小毛毛雨", en: "Light drizzle" },
  53: { zh: "中等毛毛雨", en: "Moderate drizzle" },
  55: { zh: "大毛毛雨", en: "Dense drizzle" },
  56: { zh: "冻毛毛雨", en: "Light freezing drizzle" },
  57: { zh: "强冻毛毛雨", en: "Dense freezing drizzle" },
  61: { zh: "小雨", en: "Slight rain" },
  63: { zh: "中雨", en: "Moderate rain" },
  65: { zh: "大雨", en: "Heavy rain" },
  66: { zh: "小冻雨", en: "Light freezing rain" },
  67: { zh: "强冻雨", en: "Heavy freezing rain" },
  71: { zh: "小雪", en: "Slight snow" },
  73: { zh: "中雪", en: "Moderate snow" },
  75: { zh: "大雪", en: "Heavy snow" },
  77: { zh: "雪粒", en: "Snow grains" },
  80: { zh: "小阵雨", en: "Slight rain showers" },
  81: { zh: "中等阵雨", en: "Moderate rain showers" },
  82: { zh: "强阵雨", en: "Violent rain showers" },
  85: { zh: "小阵雪", en: "Slight snow showers" },
  86: { zh: "大阵雪", en: "Heavy snow showers" },
  95: { zh: "雷暴", en: "Thunderstorm" },
  96: { zh: "雷暴伴小冰雹", en: "Thunderstorm with slight hail" },
  99: { zh: "雷暴伴大冰雹", en: "Thunderstorm with heavy hail" },
};

function describeWeatherCode(code: unknown) {
  if (typeof code !== "number") return { zh: "未知", en: "Unknown" };
  return WMO_WEATHER_CODES[code] ?? { zh: `天气代码 ${code}`, en: `Weather code ${code}` };
}

function defaultTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function validTimeZone(value: unknown) {
  const tz = typeof value === "string" && value.trim() ? value.trim() : defaultTimeZone();
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

function boundedSignal(signal: AbortSignal, timeoutMs: number) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return AbortSignal.any([signal, timeout]);
}

function runGetCurrentTime(args: Record<string, unknown>, nowMs: number): BotChatToolOutcome {
  const tz = validTimeZone(args.timeZone);
  if (!tz) {
    return { text: JSON.stringify({ ok: false, error: "Invalid IANA timeZone." }), isError: true };
  }
  const now = new Date(nowMs);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "long",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return {
    text: JSON.stringify({
      ok: true,
      timeZone: tz,
      iso: now.toISOString(),
      date: `${parts.year}-${parts.month}-${parts.day}`,
      time: `${parts.hour}:${parts.minute}:${parts.second}`,
      weekday: parts.weekday,
    }),
  };
}

interface GeocodingResponse {
  results?: Array<{
    name?: string;
    admin1?: string;
    country?: string;
    latitude?: number;
    longitude?: number;
    timezone?: string;
  }>;
}

interface ForecastResponse {
  timezone?: string;
  current?: {
    time?: string;
    temperature_2m?: number;
    apparent_temperature?: number;
    relative_humidity_2m?: number;
    precipitation?: number;
    weather_code?: number;
    wind_speed_10m?: number;
  };
  daily?: {
    time?: string[];
    weather_code?: number[];
    temperature_2m_max?: number[];
    temperature_2m_min?: number[];
    precipitation_probability_max?: number[];
  };
}

async function runGetWeather(
  args: Record<string, unknown>,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<BotChatToolOutcome> {
  const rawLocation = typeof args.location === "string" ? args.location.trim() : "";
  if (!rawLocation || rawLocation.length > 80 || /\p{Cc}/u.test(rawLocation)) {
    return {
      text: JSON.stringify({ ok: false, error: "Please provide a valid city or location name." }),
      isError: true,
    };
  }
  const rawDays = typeof args.days === "number" ? Math.round(args.days) : 3;
  const days = Math.min(5, Math.max(1, Number.isFinite(rawDays) ? rawDays : 3));
  const requestSignal = boundedSignal(signal, 8000);
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(rawLocation)}&count=1&language=zh&format=json`;
  const geoRes = await fetchImpl(geoUrl, { signal: requestSignal });
  if (!geoRes.ok) {
    return {
      text: JSON.stringify({ ok: false, error: `Weather geocoding failed (${geoRes.status}).` }),
      isError: true,
    };
  }
  const geoData = (await geoRes.json()) as GeocodingResponse;
  const place = geoData.results?.[0];
  if (
    !place ||
    typeof place.latitude !== "number" ||
    typeof place.longitude !== "number" ||
    !Number.isFinite(place.latitude) ||
    !Number.isFinite(place.longitude)
  ) {
    return {
      text: JSON.stringify({
        ok: false,
        error: `Could not find location "${rawLocation}". Try a city name such as Beijing or 上海.`,
      }),
      isError: true,
    };
  }

  const forecastUrl =
    "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${encodeURIComponent(String(place.latitude))}` +
    `&longitude=${encodeURIComponent(String(place.longitude))}` +
    "&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
    `&timezone=auto&forecast_days=${days}`;
  const forecastRes = await fetchImpl(forecastUrl, { signal: requestSignal });
  if (!forecastRes.ok) {
    return {
      text: JSON.stringify({
        ok: false,
        error: `Weather forecast failed (${forecastRes.status}).`,
      }),
      isError: true,
    };
  }
  const forecast = (await forecastRes.json()) as ForecastResponse;
  if (!Number.isFinite(forecast.current?.temperature_2m) && !forecast.daily?.time?.length) {
    return {
      text: JSON.stringify({ ok: false, error: "No weather observations returned." }),
      isError: true,
    };
  }
  const current = forecast.current;
  const dailyTimes = forecast.daily?.time ?? [];
  const daily = dailyTimes.slice(0, days).map((date, idx) => {
    const cond = describeWeatherCode(forecast.daily?.weather_code?.[idx]);
    return {
      date,
      conditionZh: cond.zh,
      conditionEn: cond.en,
      tempMinC: forecast.daily?.temperature_2m_min?.[idx],
      tempMaxC: forecast.daily?.temperature_2m_max?.[idx],
      precipitationProbabilityMaxPct: forecast.daily?.precipitation_probability_max?.[idx],
    };
  });
  const currentCond = describeWeatherCode(current?.weather_code);
  return {
    text: JSON.stringify({
      ok: true,
      source: "open-meteo.com",
      location: {
        name: place.name ?? rawLocation,
        admin1: place.admin1,
        country: place.country,
        timeZone: forecast.timezone ?? place.timezone,
      },
      current: current
        ? {
            observedAt: current.time,
            conditionZh: currentCond.zh,
            conditionEn: currentCond.en,
            temperatureC: current.temperature_2m,
            apparentTemperatureC: current.apparent_temperature,
            humidityPct: current.relative_humidity_2m,
            precipitationMm: current.precipitation,
            windSpeedKmh: current.wind_speed_10m,
          }
        : null,
      daily,
    }),
  };
}

function runListScheduledTasks(ctx: BotChatToolContext): BotChatToolOutcome {
  if (!ctx.automations) {
    return {
      text: JSON.stringify({ ok: false, error: "Scheduled tasks are unavailable." }),
      isError: true,
    };
  }
  const items = ctx.automations
    .list({ workspaceId: ctx.workspaceId, botId: ctx.botId })
    .slice(0, 20)
    .map((item) => ({
      id: item.id,
      name: item.name,
      mode: item.mode ?? "task",
      status: item.status,
      reason: item.reason,
      schedule: item.schedule,
      nextAt: item.nextAt,
      attempts: item.attempts,
      maxRuns: item.maxRuns,
      prompt: item.prompt.slice(0, 200),
    }));
  return { text: JSON.stringify({ ok: true, count: items.length, tasks: items }) };
}

function runCreateScheduledTask(
  args: Record<string, unknown>,
  ctx: BotChatToolContext,
): BotChatToolOutcome {
  if (!ctx.automations || !ctx.allowScheduleCreate || !ctx.threadId) {
    return {
      text: JSON.stringify({
        ok: false,
        error: "Creating scheduled tasks is not available in this context.",
      }),
      isError: true,
    };
  }
  const name = typeof args.name === "string" ? args.name.trim() : "";
  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
  if (!name || name.length > 96 || !prompt || prompt.length > 2000) {
    return {
      text: JSON.stringify({
        ok: false,
        error: "Both name (1-96 chars) and prompt (1-2000 chars) are required.",
      }),
      isError: true,
    };
  }
  const tz = validTimeZone(args.timeZone);
  if (!tz) {
    return { text: JSON.stringify({ ok: false, error: "Invalid IANA timeZone." }), isError: true };
  }
  const kind = args.scheduleKind;
  let rawSchedule: unknown;
  if (kind === "daily") {
    const time = typeof args.time === "string" ? args.time.trim() : "";
    rawSchedule = {
      kind: "daily",
      time,
      timeZone: tz,
      ...(typeof args.weekdaysOnly === "boolean" ? { weekdaysOnly: args.weekdaysOnly } : {}),
    };
  } else if (kind === "interval" || kind === "once") {
    const mins =
      typeof args.intervalMinutes === "number" && Number.isInteger(args.intervalMinutes)
        ? args.intervalMinutes
        : NaN;
    rawSchedule = {
      kind: "interval",
      intervalSeconds: mins * 60,
      timeZone: tz,
    };
  } else {
    return {
      text: JSON.stringify({
        ok: false,
        error: 'scheduleKind must be "once", "daily" or "interval".',
      }),
      isError: true,
    };
  }
  const parsedSchedule = BotPlanScheduleSchema.safeParse(rawSchedule);
  if (!parsedSchedule.success) {
    return {
      text: JSON.stringify({
        ok: false,
        error:
          "Invalid schedule. Daily schedules need HH:MM (24-hour); intervals need 1 to 44640 minutes.",
      }),
      isError: true,
    };
  }
  const rawMaxRuns = typeof args.maxRuns === "number" ? Math.round(args.maxRuns) : 30;
  const maxRuns = Math.min(100, Math.max(1, Number.isFinite(rawMaxRuns) ? rawMaxRuns : 30));
  const created = ctx.automations.create(
    {
      workspaceId: ctx.workspaceId,
      botId: ctx.botId,
      threadId: ctx.threadId,
      mode: "chat",
      ...(kind === "once" ? { delivery: "message" as const } : {}),
      name,
      prompt,
      schedule: parsedSchedule.data,
      maxRuns: kind === "once" ? 1 : maxRuns,
      failureLimit: 2,
    },
    { allowPendingThread: ctx.allowPendingThread },
  );
  return {
    text: JSON.stringify({
      ok: true,
      id: created.id,
      name: created.name,
      mode: "chat",
      status: created.status,
      schedule: created.schedule,
      nextAt: created.nextAt,
      maxRuns: created.maxRuns,
      requiresUserConfirmation: true,
      note: "Saved as a draft scheduled chat task. Tell the user to open the Bot's Automations panel and click Review & enable to activate it.",
    }),
  };
}

export function botChatTools(ctx: BotChatToolContext): Tool[] {
  const tools: Tool[] = [
    {
      name: "get_current_time",
      description:
        "Get the current date, time, weekday, and time zone. Use when the user asks for the current time/date or when computing relative schedules.",
      parameters: {
        type: "object",
        properties: {
          timeZone: {
            type: "string",
            description:
              "Optional IANA time zone name (e.g. Asia/Shanghai, UTC). Defaults to local.",
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: "get_weather",
      description:
        "Look up live current weather and a 1-5 day forecast for any city or location worldwide.",
      parameters: {
        type: "object",
        properties: {
          location: {
            type: "string",
            description:
              "City or place name (Chinese or English), e.g. 北京, Beijing, 上海, Tokyo.",
          },
          days: {
            type: "integer",
            minimum: 1,
            maximum: 5,
            description: "Number of forecast days (1 to 5, default 3).",
          },
        },
        required: ["location"],
        additionalProperties: false,
      },
    },
    exchangeRateTool,
  ];
  if (ctx.automations) {
    tools.push({
      name: "list_scheduled_tasks",
      description:
        "List this Bot's existing scheduled tasks and automations (status, schedule, next run time, and prompt).",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    });
    if (ctx.allowScheduleCreate && ctx.threadId) {
      tools.push({
        name: "create_scheduled_task",
        description:
          "Create a draft scheduled chat task (e.g., daily weather report, periodic reminder, or recurring check-in) for this Bot. Does not require a code folder. Saved as a draft so the user can review and enable it in the Automations panel.",
        parameters: {
          type: "object",
          properties: {
            name: {
              type: "string",
              description: "Short display name for the scheduled task (1-96 characters).",
            },
            prompt: {
              type: "string",
              description:
                "Instruction executed by the Bot each time the schedule fires (e.g. '查询北京今日实时天气并给出穿衣建议').",
            },
            scheduleKind: {
              type: "string",
              enum: ["once", "daily", "interval"],
              description:
                "Use 'once' for a single delayed message (prompt is the exact message), 'daily' for a fixed clock time or 'interval' for repeating minutes.",
            },
            time: {
              type: "string",
              description: "24-hour HH:MM time when scheduleKind is 'daily', e.g. '08:00'.",
            },
            weekdaysOnly: {
              type: "boolean",
              description: "When scheduleKind is 'daily', run Monday-Friday only if true.",
            },
            intervalMinutes: {
              type: "integer",
              minimum: 1,
              maximum: 44640,
              description:
                "Minutes after confirmation for 'once', or repeat interval for 'interval'.",
            },
            timeZone: {
              type: "string",
              description: "Optional IANA time zone (defaults to host local time zone).",
            },
            maxRuns: {
              type: "integer",
              minimum: 1,
              maximum: 100,
              description: "Maximum runs before auto-stopping (default 30).",
            },
          },
          required: ["name", "prompt", "scheduleKind"],
          additionalProperties: false,
        },
      });
    }
  }
  return tools;
}

export async function executeBotChatTool(
  call: ToolCall,
  ctx: BotChatToolContext,
  signal: AbortSignal,
): Promise<BotChatToolOutcome> {
  if (call.argumentsError) {
    return {
      text: JSON.stringify({ ok: false, error: "Invalid tool arguments." }),
      isError: true,
    };
  }
  const args = (call.arguments ?? {}) as Record<string, unknown>;
  try {
    let outcome: BotChatToolOutcome;
    switch (call.name) {
      case "get_current_time":
        outcome = runGetCurrentTime(args, ctx.nowMs ? ctx.nowMs() : Date.now());
        break;
      case "get_weather":
        outcome = await runGetWeather(args, ctx.fetchImpl ?? fetch, signal);
        break;
      case "get_exchange_rate":
        outcome = {
          text: JSON.stringify(await lookupExchangeRate(args, ctx.fetchImpl ?? fetch, signal)),
        };
        break;
      case "list_scheduled_tasks":
        outcome = runListScheduledTasks(ctx);
        break;
      case "create_scheduled_task":
        outcome = runCreateScheduledTask(args, ctx);
        break;
      default:
        outcome = {
          text: JSON.stringify({ ok: false, error: `Unknown tool "${call.name}".` }),
          isError: true,
        };
    }
    return {
      text: redactSecrets(outcome.text).slice(0, 6000),
      isError: outcome.isError,
    };
  } catch (err) {
    if (signal.aborted) throw err;
    return {
      text: JSON.stringify({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : "Tool execution failed.").slice(
          0,
          300,
        ),
      }),
      isError: true,
    };
  }
}
