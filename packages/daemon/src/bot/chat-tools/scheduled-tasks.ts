import type { Locale } from "../chat-language/input.js";
import { messages, translate } from "../chat-language/messages.js";
import { defineChatTool, type BotChatToolContext, type ChatTool } from "./types.js";
import { BotPlanScheduleSchema, type BotAutomation } from "@kipivo/protocol/domain";
import { resolveTimeZone } from "./time-zone.js";

function formatSchedule({ tasks: items }: ReturnType<typeof listResult>, locale: Locale) {
  if (!items.length) return messages[locale].empty;
  return items
    .map((item) => {
      const at =
        item.status === "enabled" ? " · " + new Date(item.nextAt).toLocaleString(locale) : "";
      return "- " + item.name + " · " + messages[locale].status[item.status] + at;
    })
    .join("\n");
}

function listResult(items: BotAutomation[]) {
  const tasks = items.map((item) => ({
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
  return { ok: true, count: tasks.length, tasks };
}

function parseSchedule(args: Record<string, unknown>) {
  const tz = resolveTimeZone(args.timeZone);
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
    throw new Error('scheduleKind must be "once", "daily" or "interval".');
  }
  const parsedSchedule = BotPlanScheduleSchema.safeParse(rawSchedule);
  if (!parsedSchedule.success) {
    throw new Error(
      "Invalid schedule. Daily schedules need HH:MM (24-hour); intervals need 1 to 44640 minutes.",
    );
  }
  return parsedSchedule.data;
}

function runCreateScheduledTask(
  args: Record<string, unknown>,
  ctx: BotChatToolContext & Required<Pick<BotChatToolContext, "threadId" | "automations">>,
  attempted: Set<string>,
) {
  const name = typeof args.name === "string" ? args.name.trim() : "";
  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
  if (!name || name.length > 96 || !prompt || prompt.length > 2000) {
    throw new Error("Both name (1-96 chars) and prompt (1-2000 chars) are required.");
  }
  const schedule = parseSchedule(args);
  const once = args.scheduleKind === "once";
  const rawMaxRuns = typeof args.maxRuns === "number" ? Math.round(args.maxRuns) : 30;
  const maxRuns = Math.min(100, Math.max(1, Number.isFinite(rawMaxRuns) ? rawMaxRuns : 30));
  // A model can repeat a write in a single response or a later tool round.
  // Do not retry an uncertain write, even with a different display title.
  const key = JSON.stringify([schedule, once, prompt, once ? 1 : maxRuns]);
  if (attempted.has(key)) throw new Error("Draft already attempted this turn. Do not retry.");
  attempted.add(key);
  const created = ctx.automations.create(
    {
      workspaceId: ctx.workspaceId,
      botId: ctx.botId,
      threadId: ctx.threadId,
      mode: "chat",
      ...(once ? { delivery: "message" as const } : {}),
      name,
      prompt,
      schedule,
      maxRuns: once ? 1 : maxRuns,
      failureLimit: 2,
    },
    { allowPendingThread: ctx.allowPendingThread },
  );
  return {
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
  };
}

export function scheduledTools(ctx: BotChatToolContext): ChatTool[] {
  const { automations, threadId, workspaceId, botId } = ctx;
  if (!automations) return [];
  const list = () => automations.list({ workspaceId, botId }).slice(0, 20);
  const tools: ChatTool[] = [
    defineChatTool({
      definition: {
        name: "list_scheduled_tasks",
        description:
          "List this Bot's existing scheduled tasks and automations (status, schedule, next run time, and prompt).",
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
      },
      execute: () => listResult(list()),
      render: formatSchedule,
    }),
  ];
  if (!threadId || !ctx.allowScheduleCreate) return tools;

  const attempted = new Set<string>();
  const create = (args: Record<string, unknown>) =>
    runCreateScheduledTask(args, { ...ctx, threadId, automations }, attempted);
  tools.push(
    defineChatTool({
      definition: {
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
      },
      execute: create,
      guidance:
        "Create a reminder draft only for an explicit user request. Never schedule hypothetical, quoted, negated or example text. For a one-time reminder copy the exact message, and explain the user must confirm the draft before delivery.",
      render: (_created, locale, args) =>
        translate(locale, "saved", {
          minutes: Number(args.intervalMinutes),
          message: String(args.prompt),
        }),
    }),
  );
  return tools;
}
