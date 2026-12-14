import { currency } from "../chat-tools/currency.js";
import type { ToolCall } from "@earendil-works/pi-ai";
import type { Locale } from "./input.js";
import { messages } from "./messages.js";

// Only complete commands, explicit ISO pairs and exact local phrases. Never
// split ordinary sentences to guess a place, an amount or a reminder body.
const literals = new Map<string, string>([
  ...[
    "现在几点",
    "现在几点了",
    "现在的时间",
    "今天几号",
    "今天星期几",
    "現在幾點",
    "what time is it",
    "what's the time",
    "what is the time",
    "qué hora es",
    "كم الساعة",
    "今何時",
    "지금 몇 시야",
  ].map((text) => [text, "get_current_time"] as const),
  ...[
    "我的提醒",
    "我的定时任务",
    "我的提醒清單",
    "list reminders",
    "list scheduled tasks",
    "mis recordatorios",
    "تذكيراتي",
    "リマインダー一覧",
    "내 알림",
  ].map((text) => [text, "list_scheduled_tasks"] as const),
]);
function call(name: string, args: ToolCall["arguments"] = {}): ToolCall {
  return { type: "toolCall", id: "shortcut", name, arguments: args };
}

export function shortcutCall(question: string, locale: Locale) {
  const text = question.trim();
  if (/[\r\n]/.test(text)) return;
  const literal = literals.get(
    text
      .toLowerCase()
      .replace(/^¿/u, "")
      .replace(/[?？؟。]$/u, ""),
  );
  if (literal) return call(literal);
  const weather = /^\/weather +([\p{L}][\p{L}\p{M} .’'-]{0,78}[\p{L}\p{M}])$/iu.exec(text);
  if (weather) return call("get_weather", { location: weather[1]!, days: 3 });

  const pair = /^(?:(\d{1,12}(?:\.\d{1,6})?) +)?([a-z]{3})(?: *\/ *| +to +)([a-z]{3})$/i.exec(text);
  if (pair) {
    const base = currency(pair[2]),
      quote = currency(pair[3]);
    if (base && quote && base !== quote)
      return call("get_exchange_rate", { base, quote, amount: Number(pair[1] ?? 1) });
  }
  // Preserve the existing exact one-shot syntax. The message stays local;
  // creating a draft still requires the same session capability and confirmation.
  const once = /^(?:\/remind +(\d{1,5})m +|(\d{1,5})分钟后(?:给我发个|提醒我)[:： ]*)(.+)$/u.exec(
    text,
  );
  if (once) {
    const intervalMinutes = Number(once[1] ?? once[2]);
    const prompt = once[3]!.trim();
    if (intervalMinutes >= 1 && intervalMinutes <= 44640 && prompt && prompt.length <= 2000)
      return call("create_scheduled_task", {
        scheduleKind: "once",
        intervalMinutes,
        name: messages[locale].once,
        prompt,
      });
  }
}
