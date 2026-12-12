import { randomUUID } from "node:crypto";
import { planTemplate, type CoreRpcClient } from "@kipivo/client";
import { BotPlanConfigSchema, BotPlanScheduleSchema, type BotPlan } from "@kipivo/protocol/domain";

export async function runBotPlans(
  client: CoreRpcClient,
  args: readonly string[],
  print: (value: unknown) => void,
) {
  const [command] = args;
  const api = client.botPlans;
  function flag(name: string) {
    const index = args.indexOf("--" + name);
    if (index < 0) return;
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error("Missing value for --" + name);
    return value;
  }
  function need(name: string) {
    const value = flag(name);
    if (!value) throw new Error("Missing --" + name);
    return value;
  }
  const description = flag("describe");
  if (description) {
    if (!["preview", "create", "edit", "update"].includes(command ?? ""))
      throw new Error("--describe is only available for preview, create or edit");
    if (args.filter((a) => a === "--describe").length !== 1)
      throw new Error("Describe one schedule at a time");
    if (command !== "preview" && !args.includes("--confirm"))
      throw new Error(
        "Preview the schedule with bot plans preview --describe, then pass --confirm",
      );
  }
  const schedule = (previous?: BotPlan["schedule"]) => botSchedule(flag, previous);
  if (command === "preview") {
    const value = schedule();
    const preview = await api.preview({ schedule: value });
    return print({ ...preview, schedule: value });
  }
  const botId = need("bot");
  const workspaceId =
    flag("workspace") ?? (await client.bots.list({})).find((b) => b.id === botId)?.workspaceId;
  if (!workspaceId) throw new Error("Unknown Bot");
  const scope = { workspaceId, botId };
  if (command === "list") return print(await api.list(scope));
  if (command === "reports")
    return print(
      await api.reports({
        ...scope,
        threadId: flag("thread"),
        before: flag("before"),
        unreadOnly: args.includes("--unread"),
      }),
    );
  if (command === "read") return print(await api.read({ ...scope, receiptId: need("receipt") }));
  function config(previous?: BotPlan) {
    const goal = flag("goal"),
      quiet = flag("quiet"),
      notify = flag("notify");
    if (notify && notify !== "on" && notify !== "off") throw new Error("Expected --notify on|off");
    if (quiet && quiet !== "off" && !/^\d\d:\d\d-\d\d:\d\d$/.test(quiet))
      throw new Error("Expected --quiet HH:mm-HH:mm|off");
    return BotPlanConfigSchema.parse({
      ...scope,
      name: flag("name") ?? previous?.name ?? "Project check",
      projectId: flag("project") ?? previous?.projectId ?? need("project"),
      threadId: flag("thread") ?? previous?.threadId ?? need("thread"),
      goalId: goal === "none" ? null : (goal ?? previous?.goalId ?? null),
      schedule: schedule(previous?.schedule),
      notify: notify ? notify === "on" : (previous?.notify ?? false),
      quietHours:
        quiet === "off"
          ? null
          : quiet
            ? { start: quiet.slice(0, 5), end: quiet.slice(6) }
            : (previous?.quietHours ?? null),
    });
  }
  if (command === "create") return print(await api.create(config()));
  const id = need("plan");
  if (command === "run")
    return print(await api.run({ ...scope, id, requestId: flag("request-id") ?? randomUUID() }));
  if (command === "history")
    return print(await api.history({ ...scope, id, before: flag("before") }));
  const current = (await api.list(scope)).find((p) => p.id === id);
  if (!current) throw new Error("Unknown plan");
  const target = { ...scope, id, version: current.version };
  if (command === "pause" || command === "resume") return print(await api[command](target));
  if (command === "edit" || command === "update")
    return print(
      await api.update({
        ...config(current),
        ...target,
        confirmTarget: args.includes("--confirm"),
      }),
    );
  if (command === "delete" || command === "remove") {
    if (!args.includes("--confirm"))
      throw new Error("Deleting a plan and all its reports requires --confirm");
    return print(await api.remove(target));
  }
  throw new Error(
    "Expected bot plans list|preview|create|edit|pause|resume|delete|run|history|reports|read",
  );
}

export function botSchedule(
  flag: (name: string) => string | undefined,
  previous?: BotPlan["schedule"],
) {
  const description = flag("describe");
  const weekdays = flag("weekdays");
  const time = flag("daily") ?? weekdays,
    interval = flag("interval");
  if ((time && interval) || (weekdays && flag("daily")))
    throw new Error("Choose --daily HH:mm, --weekdays HH:mm or --interval SECONDS");
  const timeZone =
    flag("timezone") ?? previous?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (description) {
    if (time || interval) throw new Error("Choose --describe or an explicit schedule");
    const parsed = planTemplate(description, timeZone);
    if (!parsed)
      throw new Error(
        "Unsupported time or time zone. Try 'every 30 minutes' or 'weekdays at 09:00'.",
      );
    return parsed;
  }
  if (!time && !interval && !previous)
    throw new Error("Expected --daily HH:mm or --interval SECONDS");
  return BotPlanScheduleSchema.parse(
    time
      ? { kind: "daily", time, timeZone, weekdaysOnly: !!weekdays }
      : interval
        ? { kind: "interval", intervalSeconds: Number(interval), timeZone }
        : { ...previous, timeZone },
  );
}
