import type { BotPlanSchedule } from "@kipivo/protocol/domain";

// Intentionally narrow grammar for local suggestions. Only the user-confirmed form can create a plan.
export function planTemplate(text: string, timeZone: string): BotPlanSchedule | undefined {
  const value = text.trim().toLowerCase().replaceAll("：", ":");
  const cn =
    /^(每天|每个工作日|工作日)\s*(上午|早上|下午|晚上)?\s*(?:(\d{1,2})(?:点|:(\d\d)))?\s*(?:帮我)?(?:看|检查|查看)?(?:项目|失败任务|运行)?$/.exec(
      value,
    );
  const en =
    /^(daily|every day|weekdays|every weekday)(?: at)? (\d{1,2}):(\d\d)(?: check (?:project|runs|failures))?$/.exec(
      value,
    );
  if (!cn && !en) return;
  const period = cn?.[2];
  if (cn && !period && !cn[3]) return;
  let hour = Number(cn?.[3] ?? en?.[2] ?? (period === "下午" ? 3 : period === "晚上" ? 8 : 9));
  const minute = Number(cn?.[4] ?? en?.[3] ?? 0);
  if (hour > 23 || minute > 59 || (period && (hour < 1 || hour > 12))) return;
  if (period) hour = (hour % 12) + (period === "下午" || period === "晚上" ? 12 : 0);
  return {
    kind: "daily",
    timeZone,
    time: [hour, minute].map((v) => String(v).padStart(2, "0")).join(":"),
    weekdaysOnly: /工作日|weekday/.test(value),
  };
}
