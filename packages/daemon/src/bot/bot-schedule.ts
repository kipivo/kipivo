import { assistantPolicy } from "@kipivo/core";
import type { BotPlan, BotPlanSchedule } from "@kipivo/protocol/domain";

const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

function localClock(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return (timestamp: number) => {
    const fields = Object.fromEntries(
      format.formatToParts(timestamp).map((p) => [p.type, p.value]),
    );
    return Date.UTC(
      Number(fields.year),
      Number(fields.month) - 1,
      Number(fields.day),
      Number(fields.hour),
      Number(fields.minute),
    );
  };
}
function minutes(value: string) {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}

// Wall-clock daily schedules skip nonexistent times and fire once at the first instant of a fold.
function daily(
  schedule: Extract<BotPlanSchedule, { kind: "daily" }>,
  now: number,
  direction: 1 | -1,
) {
  const wall = localClock(schedule.timeZone);
  const today = Math.floor(wall(now) / day) * day;
  for (let distance = 0; distance <= 7; distance++) {
    const desired = today + distance * direction * day + minutes(schedule.time) * 60_000;
    if (schedule.weekdaysOnly && [0, 6].includes(new Date(desired).getUTCDay())) continue;
    const offsets = new Set([desired - day, desired, desired + day].map((t) => wall(t) - t));
    const first = Math.min(
      ...Array.from(offsets, (o) => desired - o).filter((t) => wall(t) === desired),
    );
    if (Number.isFinite(first) && (direction === 1 ? first > now : first <= now)) return first;
  }
  throw new Error("Daily schedule not representable");
}

export function nextBotPlanAt(schedule: BotPlanSchedule, now: number) {
  return iso(
    schedule.kind === "daily" ? daily(schedule, now, 1) : now + schedule.intervalSeconds * 1000,
  );
}
export function botPlanOccurrence(
  { schedule, nextAt }: Pick<BotPlan, "schedule" | "nextAt">,
  now: number,
) {
  const start = Date.parse(nextAt);
  const scheduled =
    schedule.kind === "daily"
      ? daily(schedule, now, -1)
      : now - ((now - start) % (schedule.intervalSeconds * 1000));
  return { scheduledFor: iso(scheduled), nextAt: nextBotPlanAt(schedule, scheduled) };
}
export function mayNotify(
  { notify, quietHours, schedule }: Pick<BotPlan, "schedule" | "notify" | "quietHours">,
  now: number,
) {
  if (!notify || !quietHours) return notify;
  const time = (localClock(schedule.timeZone)(now) % day) / 60_000;
  const start = minutes(quietHours.start),
    end = minutes(quietHours.end);
  return !assistantPolicy.isWithinQuietWindow(time, start, end);
}
