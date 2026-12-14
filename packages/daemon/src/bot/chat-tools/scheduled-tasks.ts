import type { Locale } from "../chat-language/input.js";
import { messages, translate } from "../chat-language/messages.js";
import { defineChatTool, type BotChatToolContext, type ChatTool } from "./types.js";
import { BotPlanScheduleSchema, type BotAutomationListItem } from "@kipivo/protocol/domain";
import { resolveTimeZone } from "./time-zone.js";

function formatSchedule({ tasks: items }: ReturnType<typeof listResult>, locale: Locale) {
  if (!items.length) return messages[locale].empty;
  return items
    .map((item) => {
      const at = item.nextAt ? " · " + new Date(item.nextAt).toLocaleString(locale) : "";
      return "- " + item.name + " · " + messages[locale].status[item.status] + at;
    })
    .join("\n");
}

function listResult(items: BotAutomationListItem[]) {
  const tasks = items.map((item) => ({
    id: item.id,
    name: item.name,
    mode: item.mode ?? "task",
    status: item.status,
    reason: item.reason,
    latestRun: item.latestRun,
    schedule: item.schedule,
    delivery: item.delivery ?? (item.mode === "chat" ? "agent" : "task"),
    nextAt: item.status === "enabled" ? item.nextAt : undefined,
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
  ctx: BotChatToolContext &
    Required<Pick<BotChatToolContext, "threadId" | "automations">> & { attempted: Set<string> },
  delivery: "message" | "agent",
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
  if (ctx.attempted.has(key)) throw new Error("Draft already attempted this turn. Do not retry.");
  ctx.attempted.add(key);
  const created = ctx.automations.create(
    {
      workspaceId: ctx.workspaceId,
      botId: ctx.botId,
      threadId: ctx.threadId,
      mode: "chat",
      ...(delivery === "message" ? { delivery } : {}),
      name,
      prompt,
      schedule,
      maxRuns: once ? 1 : maxRuns,
      failureLimit: 2,
    },
    {
      allowPendingThread: ctx.allowPendingThread,
      chatModelProfile: delivery === "agent" ? ctx.activeProfile?.() : undefined,
    },
  );
  return {
    ok: true,
    id: created.id,
    name: created.name,
    mode: "chat",
    status: created.status,
    schedule: created.schedule,
    delivery,
    modelProfile: delivery === "agent" ? created.modelProfile : undefined,
    maxRuns: created.maxRuns,
    requiresUserConfirmation: true,
    note:
      delivery === "message"
        ? "After confirmation the exact message will appear here. No model will run."
        : "After confirmation the Bot will execute the instruction when due and post its result here. No lookup is needed now.",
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

  const target = { ...ctx, threadId, automations, attempted: new Set<string>() };
  const name = { type: "string", minLength: 1, maxLength: 96, description: "Short display title." };
  const intervalMinutes = {
    type: "integer",
    minimum: 1,
    maximum: 44640,
    description:
      "Minutes from confirmation until delivery or execution. For intervals, minutes between runs.",
  };
  tools.push(
    defineChatTool({
      definition: {
        name: "create_reminder",
        description:
          "Draft a one-time literal message or reminder for the user. Only sends fixed text. Cannot perform a lookup or an action.",
        parameters: {
          type: "object",
          properties: {
            name,
            intervalMinutes,
            message: {
              type: "string",
              minLength: 1,
              maxLength: 2000,
              description: "Final text to show verbatim. Preserve exact wording when supplied.",
            },
          },
          required: ["name", "message", "intervalMinutes"],
          additionalProperties: false,
        },
      },
      execute: ({ name, message, intervalMinutes }) =>
        runCreateScheduledTask(
          { name, prompt: message, scheduleKind: "once", intervalMinutes },
          target,
          "message",
        ),
      render: (_created, locale, args) =>
        translate(locale, "saved", {
          minutes: Number(args.intervalMinutes),
          message: String(args.message),
        }),
    }),
    defineChatTool({
      definition: {
        name: "create_scheduled_task",
        description:
          "Draft an instruction for the Bot to execute when due and send the result to this chat, including one-time delayed lookups.",
        parameters: {
          type: "object",
          properties: {
            name,
            prompt: {
              type: "string",
              minLength: 1,
              maxLength: 2000,
              description:
                "Self-contained instruction to execute NOW at trigger time, in the user's language. Preserve location, timezone and constraints. Omit scheduling instructions and precomputed answers.",
            },
            scheduleKind: {
              type: "string",
              enum: ["once", "daily", "interval"],
              description:
                "Use 'once' to execute after a delay, 'daily' for a fixed clock time or 'interval' for repeating minutes.",
            },
            time: {
              type: "string",
              description: "24-hour HH:MM time when scheduleKind is 'daily', e.g. '08:00'.",
            },
            weekdaysOnly: {
              type: "boolean",
              description: "When scheduleKind is 'daily', run Monday-Friday only if true.",
            },
            intervalMinutes,
            timeZone: {
              type: "string",
              description: "Optional IANA time zone (defaults to host local time zone).",
            },
            maxRuns: {
              type: "integer",
              minimum: 1,
              maximum: 100,
              description:
                "Repeating schedules only (default 30). A one-time task always runs once.",
            },
          },
          required: ["name", "prompt", "scheduleKind"],
          additionalProperties: false,
        },
      },
      execute: (args) => runCreateScheduledTask(args, target, "agent"),
      guidance:
        "Only draft schedules for explicit requests, never quoted, negated, hypothetical or example requests. In any language distinguish who acts. For 'remind me to check the time' or a fixed message use create_reminder. For 'check the time in two minutes and tell me', weather or other future results use only create_scheduled_task with scheduleKind once for a single delay. Defer the lookup itself until execution. Never put a Bot instruction in a literal reminder. If unclear, ask. Briefly state what will happen and that the user must review and enable the draft in Automations. Delays start at confirmation. Do not predict an exact trigger time.",
    }),
  );
  return tools;
}
