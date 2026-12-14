import { defineChatTool, type BotChatToolContext, type ChatTool } from "./types.js";
import { resolveTimeZone } from "./time-zone.js";

function runGetCurrentTime(args: Record<string, unknown>, nowMs: number) {
  const tz = resolveTimeZone(args.timeZone);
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
    ok: true,
    timeZone: tz,
    iso: now.toISOString(),
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}:${parts.second}`,
    weekday: parts.weekday,
  };
}

export function currentTimeTool(ctx: BotChatToolContext): ChatTool {
  return defineChatTool({
    definition: {
      name: "get_current_time",
      description:
        "Get the current date, time, weekday, and time zone. Use for a live time or date lookup. A relative delay needs no clock lookup. For a delayed query, wait for the scheduled run.",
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
    render: ({ iso }: ReturnType<typeof runGetCurrentTime>, locale) =>
      new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "long" }).format(
        new Date(iso),
      ),
    execute: (args) => runGetCurrentTime(args, ctx.nowMs?.() ?? Date.now()),
  });
}
