import { ORPCError } from "@orpc/server";
import { CronExpressionParser } from "cron-parser";

type Schedule = { cron: string; timezone: string; endsAt: Date | null };

/** Cron uses five minute-granularity fields and an explicit IANA time zone. */
export function nextRoutineOccurrence(schedule: Schedule, after: Date) {
  const cron = schedule.cron.trim().replace(/\s+/g, " ");
  const { timezone } = schedule;
  try {
    // The parser also accepts shorthand and random hashed fields. Neither belongs in a
    // persisted schedule whose expansion must be stable across control-plane instances.
    if (cron.split(" ").length !== 5 || /\bH(?:\b|\()/i.test(cron)) throw new Error("Invalid cron");
    if (!/^[a-z][a-z0-9_+/-]*$/i.test(timezone)) throw new Error("Invalid timezone");
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return CronExpressionParser.parse(cron, { currentDate: after, tz: timezone }).next().toDate();
  } catch {
    throw new ORPCError("BAD_REQUEST", { message: "Invalid Routine cron expression or time zone" });
  }
}

export function planRoutine(schedule: Schedule, after: Date) {
  const next = nextRoutineOccurrence(schedule, after);
  return schedule.endsAt && next > schedule.endsAt ? null : next;
}
