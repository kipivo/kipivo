import type {
  Schedule,
  ScheduleForm,
  ScheduleOccurrence,
  ScheduleRule,
  ScheduleSummary,
  TaskResult,
} from "../../mygo.gen";

export type ScheduleModel = { providerId: string; modelId: string };
export const weekdays = ["日", "一", "二", "三", "四", "五", "六"];

export function localZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
}

export function emptySchedule(timezone = localZone()): ScheduleForm {
  return {
    name: "提醒",
    action: "local.reminder",
    kind: "once",
    timezone,
    missedPolicy: "run_once",
    text: "",
  };
}

export function changeAction(
  form: ScheduleForm,
  action: string,
  model?: ScheduleModel,
): ScheduleForm {
  const prompt = action === "agent.prompt";
  const automaticTitle = ["本机报时", "定时生成", "定时查询", "提醒"].includes(form.name);
  return {
    ...form,
    action,
    name: automaticTitle
      ? prompt
        ? "定时生成"
        : action === "local.clock"
          ? "本机报时"
          : "提醒"
      : form.name,
    text: action === "local.clock" ? "" : form.text,
    missedPolicy: prompt ? "skip" : "run_once",
    tokenLimit: undefined,
    providerId: prompt ? model?.providerId : undefined,
    modelId: prompt ? model?.modelId : undefined,
    requireSearch: undefined,
  };
}

export function changeFrequency(form: ScheduleForm, choice: string): ScheduleForm {
  const calendar = choice !== "once" && choice !== "interval";
  return {
    ...form,
    kind: calendar ? "calendar" : choice,
    frequency: calendar ? choice : undefined,
    at: calendar ? undefined : form.at,
    offset: calendar ? undefined : form.offset,
    clock: calendar ? form.clock : undefined,
    intervalSeconds: choice === "interval" ? 3600 : undefined,
    weekdays: choice === "weekly" ? [1] : undefined,
    monthDay: choice === "monthly" ? 1 : undefined,
    count: choice === "once" ? undefined : form.count,
    until: choice === "once" ? undefined : form.until,
    untilOffset: choice === "once" ? undefined : form.untilOffset,
  };
}

// Civil inputs never pass through the machine's current offset. Go resolves
// them in the chosen IANA zone, including non-existent or repeated hours.
function zoned(value: string | number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  }).formatToParts(new Date(value));
  const map = new Map(parts.map(({ type, value }) => [type, value]));
  const date = `${map.get("year")}-${map.get("month")}-${map.get("day")}`;
  const time = `${map.get("hour")}:${map.get("minute")}:${map.get("second")}`;
  return { date, time, offset: map.get("timeZoneName")?.replace("GMT", "") || "+00:00" };
}
export function instantLabel(ms: string | number, zone: string) {
  try {
    const { date, time, offset } = zoned(ms, zone);
    return date + " " + time + " UTC" + offset;
  } catch {
    return "请检查时间和时区";
  }
}

export function editForm(s: Schedule, now = Date.now()): ScheduleForm {
  const r = s.rule;
  // A future calendar boundary may be later than the next matching weekday.
  // Preserve it on edits, but never resubmit a start that has already passed.
  const first = r.kind === "interval" ? Date.parse(s.nextRunAt) : r.firstMs;
  const a = first && (r.kind !== "calendar" || first > now) ? zoned(first, s.timezone) : undefined;
  const u = r.untilMs ? zoned(r.untilMs, s.timezone) : undefined;
  return {
    action: s.action,
    name: s.name,
    text: s.prompt,
    timezone: s.timezone,
    missedPolicy: s.missedPolicy,
    kind: r.kind,
    frequency: r.frequency,
    weekdays: r.weekdays,
    monthDay: r.monthDay,
    clock: r.clock,
    intervalSeconds: r.intervalSeconds,
    at: a && a.date + "T" + a.time,
    offset: a?.offset,
    until: u && u.date + "T" + u.time,
    untilOffset: u?.offset,
    count: r.count ? Math.max(1, r.count - s.slots) : undefined,
    providerId: s.providerId || undefined,
    modelId: s.modelId || undefined,
    tokenLimit: s.tokenLimit || undefined,
    requireSearch: s.requireSearch,
  };
}

export function cadence(f: ScheduleForm | ScheduleRule) {
  switch (f.kind) {
    case "once":
      return "仅一次";
    case "interval": {
      const n = f.intervalSeconds ?? 0;
      if (!n) return "固定间隔";
      if (n % 3600 === 0) return "每隔 " + n / 3600 + " 小时";
      return n % 60 === 0 ? "每隔 " + n / 60 + " 分钟" : "每隔 " + n + " 秒";
    }
    case "calendar": {
      const period =
        f.frequency === "weekly"
          ? "每周" + f.weekdays?.map((i) => weekdays[i]).join("、")
          : f.frequency === "monthly"
            ? "每月 " + f.monthDay + " 日"
            : "每天";
      return period + " " + (f.clock ?? "");
    }
    default:
      return "Cron";
  }
}

export function target(s: ScheduleSummary) {
  return { scheduleId: s.id, revision: s.revision };
}

export const occurrenceLabels: Record<ScheduleOccurrence["status"], string> = {
  pending: "等待执行",
  running: "执行中",
  completed: "已完成",
  blocked: "已拦截",
  failed: "执行失败",
  skipped: "已跳过",
  cancelled: "已取消",
};
const reasons: Record<string, string> = {
  invalid_rule: "时间规则已失效，请修改任务",
  late: "已补执行",
  missed_window_skipped: "超过两分钟，已跳过",
  overlap: "上次尚未结束，已跳过",
  not_admitted: "未启动，可审核后重试",
  run_failed: "执行失败",
  run_cancelled: "已停止执行",
  interrupted_before_run_start: "启动前中断",
  interrupted_run_missing: "找不到执行记录，可能已计费",
  missing_scheduled_grant: "定时授权不可用",
  scheduled_access_changed: "配置或定时授权已变化，请重新审核",
  tools_required: "本次未执行，请切换到支持工具调用的模型后重新设置定时任务",
  model_required: "本次未执行，请切换到可用模型后重新设置定时任务",
  search_required: "本次未执行，请使用支持工具调用的模型并开启每次联网搜索",
  search_blocked: "搜索源解析到非公网地址，已拦截。请更换搜索源或检查网络",
  search_unavailable: "连接搜索源失败，请测试搜索源或检查网络",
  missing_evidence: "本次未取得有效的搜索结果，请检查搜索源",
  EVIDENCE_UNAVAILABLE: "本次未取得有效的搜索结果，请检查搜索源",
  RUN_INTERRUPTED: "执行中断，可能已计费",
  interrupted_on_restart: "执行中断，可能已计费",
  RUN_CANCELLED: "已停止执行",
  TOOL_DENIED: "配置或定时授权不可用",
  TOKEN_BUDGET_EXCEEDED: "剩余预算不足以发起下一轮模型请求。可提高每次 Token 预算，或留空跟随模型",
  context_overflow: "超出模型上下文长度，请缩短任务内容或更换模型",
  // Older runs used the same error code for both checks.
  CONTEXT_OVERFLOW: "上下文或本次 Token 预算不足",
  OUTPUT_LIMIT: "模型达到输出上限",
  RATE_LIMITED: "模型服务限流",
  PROVIDER_UNAVAILABLE: "模型服务暂不可用，请切换模型或稍后再试",
  PROVIDER_TIMEOUT: "模型响应超时，可能已计费",
};
export function occurrenceNote(item: Pick<TaskResult, "reason" | "errorCode" | "coalesced">) {
  // Pre-dispatch reasons give more precise recovery steps than a generic code.
  const reason =
    item.reason === "not_admitted" ||
    item.reason === "interrupted_before_run_start" ||
    item.reason === "search_blocked" ||
    item.reason === "search_unavailable" ||
    item.reason === "context_overflow" ||
    item.reason === "tools_required" ||
    item.reason === "model_required"
      ? item.reason
      : item.errorCode || item.reason;
  return [
    reasons[reason] ?? reasons[item.reason] ?? reason,
    item.coalesced > 0 ? "合并了此前 " + item.coalesced + " 次" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function usage(item: TaskResult) {
  if (item.inputTokens == null && item.outputTokens == null) return "";
  return (
    (item.estimated ? "估算或不完整 · " : "") +
    "Token " +
    (item.inputTokens ?? "—") +
    " 入 / " +
    (item.outputTokens ?? "—") +
    " 出"
  );
}

export const issues: Record<string, string> = {
  invalid_input: "请检查任务内容和错过时的处理方式。",
  invalid_timezone: "请填写有效的时区名称，如 Asia/Shanghai。",
  missing_name: "请填写任务名称。",
  missing_time: "希望什么时候执行？请补充时间。",
  invalid_time: "请检查日期和时间。",
  time_passed: "该时间已过，请重新选择执行时间。",
  ambiguous_time: "时间有多种理解，请指定一个明确的时间。",
  invalid_rule: "请选择一种时间规则并补全相关字段。",
  invalid_interval: "重复间隔最少一分钟。",
  invalid_end: "请检查结束时间或次数，确保至少有一次执行机会。",
  missing_hour: "该时区没有这个本地时间，请重新选择。",
  choose_offset: "该时间出现两次，请选择 UTC 偏移。",
  choose_until_offset: "结束时间出现两次，请选择 UTC 偏移。",
  missing_action: "请补充提醒内容或指定要生成的结果。",
  multiple_actions: "一次只能创建一项任务，请拆开设置。",
  unsupported_action: "仅支持应用内提醒、报时和生成内容。无法发给他人或执行外部操作。",
  too_long: "草稿过长，请缩短后重试。",
  invalid_budget: "每次 Token 预算请填 1 至 100000000 的整数，或留空跟随模型。",
  model_required: "当前模型不可用，请切换模型或检查配置。",
  tools_required: "这项任务需要联网搜索。请检测并开启联网，或切换到支持工具调用的模型后重新预览。",
  grant_required: "请在联网设置中允许定时任务搜索网页，然后重新预览。",
  search_required: "这项任务需要最新资料，请编辑任务并勾选「每次必须联网搜索」。",
  config_changed: "Bot、模型或联网配置已变更，请编辑并重新审核。",
  translation_unclear: "模型没有提取到明确的定时任务。可以手动补充，或作为普通消息发送。",
  no_next_occurrence: "找不到下一次执行时间，请检查规则。",
};
