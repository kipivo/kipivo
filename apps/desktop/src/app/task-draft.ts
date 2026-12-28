import type { Routine, Schedule, TaskDraft } from "../bindings.gen.js";

export interface TaskSeed {
  title: string;
  goal: string;
  date?: string;
  schedule?: Schedule;
  original?: Routine;
  needsTime?: boolean;
}

export function ruleFor(
  kind: string,
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
): Schedule {
  return {
    kind,
    zone,
    minute: kind === "interval" ? 0 : 540,
    weekdays: kind === "weekly" ? [1] : [],
    monthDay: kind === "monthly" ? 1 : 0,
    interval: kind === "interval" ? 60 : 0,
    skipMissed: false,
  };
}

const pad = (v: number) => String(v).padStart(2, "0");
export const clock = (minute: number) => pad(Math.floor(minute / 60)) + ":" + pad(minute % 60);
export const localDate = (value: Date) =>
  [value.getFullYear(), pad(value.getMonth() + 1), pad(value.getDate())].join("-");
export const minutes = (at: string) => Number(at.slice(0, 2)) * 60 + Number(at.slice(3, 5));

export function proposedTask(draft: TaskDraft, now = new Date()): TaskSeed {
  const { title, goal, kind, date, at, weekdays, monthDay, interval } = draft;
  if (kind === "once") {
    const day = new Date(now);
    if (date === "tomorrow") day.setDate(day.getDate() + 1);
    return {
      title,
      goal,
      date: (date === "today" || date === "tomorrow" ? localDate(day) : date) + "T" + at,
      needsTime: true,
    };
  }
  return {
    title,
    goal,
    schedule: { ...ruleFor(kind), minute: at ? minutes(at) : 0, weekdays, monthDay, interval },
  };
}

function shortTitle(goal: string) {
  return Array.from(goal.split(/[。！？\n]/u)[0] ?? "")
    .slice(0, 40)
    .join("");
}

const scheduleCommand = /^\/(?:schedule|计划)(?:\s+|$)/iu;

// A local command must never turn into a provider request just because
// its attachments or the current account prevent scheduling.
export function taskInputRoute(input: string, attached: boolean, offline: boolean) {
  if (!attached && !offline) return "parse";
  if (!scheduleCommand.test(input)) return "chat";
  return offline ? "ACCOUNT_UNAVAILABLE" : "SCHEDULE_ATTACHMENTS";
}

// Only potential time expressions go over the local bridge. The same host
// parser serves the CLI and WebView, without calling a model or saving a task.
export async function taskFromText(
  input: string,
  parse: (text: string) => Promise<TaskDraft | false>,
  now = new Date(),
): Promise<TaskSeed | false | undefined> {
  const explicit = scheduleCommand.test(input);
  const text = input.replace(scheduleCommand, "").trim();
  if (
    !explicit &&
    !/^(?:请|帮我|每|周一|今天|明天|every|daily|weekdays?|monthly|today|tomorrow)/iu.test(text)
  )
    return;
  const draft = await parse(text);
  if (draft === false) return false;
  if (draft.kind) return proposedTask(draft, now);
  if (explicit) return { title: shortTitle(text), goal: text, needsTime: true };
}

// Pi-style arguments are literal input. Never evaluate snippets or commands.
export function fillTemplate(text: string, args: string) {
  return text.replaceAll("$ARGUMENTS", () => args.trim());
}
