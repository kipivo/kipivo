import { BotPlanScheduleSchema, type BotPlanSchedule } from "@kipivo/protocol/domain";

// A local time suggestion only. Never extract a partial match from an unsupported instruction.
function quantity(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  if (value === "两") return 2;
  const digits = "零一二三四五六七八九";
  const parts = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(value);
  if (parts)
    return (
      (parts[1] ? digits.indexOf(parts[1]) : 1) * 10 + (parts[2] ? digits.indexOf(parts[2]) : 0)
    );
  if (value.length === 1) return digits.indexOf(value);
  return NaN;
}

function daily(value: string, timeZone: string): BotPlanSchedule | undefined {
  const cn =
    /^(每天|每个工作日|工作日|周一到周五|周一至周五)\s*(上午|早上|中午|下午|晚上)?\s*(?:([\d零一二两三四五六七八九十]{1,3})[点时](半|[\d零一二三四五六七八九十]{1,3}分)?|(\d{1,2}):(\d\d))?$/.exec(
      value,
    );
  const en =
    /^(daily|every day|weekdays|every weekday|monday to friday)(?: at)? (\d{1,2})(?::(\d\d))?\s*(am|pm)?$/.exec(
      value,
    );
  if (!cn && !en) return;
  const period = cn?.[2] ?? en?.[4];
  const hourPart = cn?.[3] ?? cn?.[5] ?? en?.[2];
  if (!hourPart && !period) return;
  if (en && !en[3] && !period) return;
  let hour = hourPart
    ? quantity(hourPart)
    : period === "下午"
      ? 3
      : period === "晚上"
        ? 8
        : period === "中午"
          ? 12
          : 9;
  const minute =
    cn?.[4] === "半" ? 30 : quantity(cn?.[4]?.slice(0, -1) ?? cn?.[6] ?? en?.[3] ?? "0");
  if (period) {
    if (hour < 1 || hour > 12) return;
    if (period === "中午") {
      if (hour === 1) hour = 13;
      if (hour < 11) return;
    } else if (period === "晚上" && hour === 12) hour = 0;
    else if (period === "上午" || period === "早上") {
      if (hour === 12) return;
    } else hour = (hour % 12) + (["下午", "晚上", "pm"].includes(period) ? 12 : 0);
  }
  const time = [hour, minute].map((v) => String(v).padStart(2, "0")).join(":");
  return { kind: "daily", timeZone, time, weekdaysOnly: /工作日|周五|weekday|friday/.test(value) };
}

export function planTemplate(text: string, timeZone: string): BotPlanSchedule | undefined {
  if (text.length > 120) return;
  const value = text
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .replace(
      /\s*(?:帮我)?(?:看|检查|查看)(?:一下)?(?:项目|失败任务|运行|待审批任务)?(?:一次)?$/u,
      "",
    )
    .replace(/(?:一次| check (?:project|runs|failures|pending approvals))$/u, "")
    .trim();
  const cn = /^每(?:隔)?\s*(半|[\d零一二两三四五六七八九十]{1,5})?\s*(分钟|小时)$/.exec(value);
  const en = /^every (?:(\d{1,5}) )?(minutes?|hours?)$/.exec(value);
  const interval = cn ?? en;
  let candidate: BotPlanSchedule | undefined;
  if (interval) {
    const hours = interval[2] === "小时" || interval[2]?.startsWith("hour");
    if (interval[1] === "半" && !hours) return;
    if (!interval[1] && (value.startsWith("每隔") || value.endsWith("s"))) return;
    const number = interval[1] === "半" ? 0.5 : quantity(interval[1] ?? "1");
    candidate = { kind: "interval", intervalSeconds: number * (hours ? 3600 : 60), timeZone };
  } else candidate = daily(value, timeZone);
  return BotPlanScheduleSchema.safeParse(candidate).data;
}

// Only a leading, complete time expression is interpreted. Keep instructions verbatim, including case.
export function automationTemplate(text: string, timeZone: string) {
  if (text.length > 7150) return;
  const input = text
    .trim()
    .replace(
      /^(?:(?:请)?(?:帮我)?(?:创建|设置)(?:一个)?(?:自动化任务|定时任务|自动化)|(?:create|schedule) (?:an? )?(?:automation|task))[\s,:：，]*/iu,
      "",
    );
  const prefix =
    /^(?:每(?:隔)?\s*(?:半|[\d零一二两三四五六七八九十]{1,5})?\s*(?:分钟|小时)(?:一次)?|(?:每天|每个工作日|工作日|周一到周五|周一至周五)\s*(?:上午|早上|中午|下午|晚上)?\s*(?:[\d零一二两三四五六七八九十]{1,3}[点时](?:半|[\d零一二三四五六七八九十]{1,3}分)?|\d{1,2}[:：]\d\d)|every (?:\d{1,5} )?(?:minutes?|hours?)(?=[\s,:])|(?:daily|every day|weekdays|every weekday|monday to friday)(?: at)? \d{1,2}(?::\d\d)?(?:\s*(?:am|pm))?(?=[\s,:]))/iu.exec(
      input,
    )?.[0];
  if (!prefix) return;
  const rest = input.slice(prefix.length);
  if (/^(?:\d|[:：]\d|[\d零一二三四五六七八九十]+分)/u.test(rest)) return;
  const prompt = rest.replace(/^[\s，,：:]+/u, "").trim();
  if (
    !prompt ||
    prompt.length > 7000 ||
    /^(?:或|和每|每隔|每天|每个工作日|or\b|and every\b|every\b|weekdays\b|daily\b)/iu.test(prompt)
  )
    return;
  const schedule = planTemplate(prefix, timeZone);
  if (schedule)
    return {
      prompt,
      name: Array.from(prompt.replace(/\s+/gu, " ")).slice(0, 40).join(""),
      time: prefix,
      schedule,
    };
}
