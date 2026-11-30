import { routineFields, type RpcOutput } from "@kipivo/protocol";

export type Routine = RpcOutput["routines"]["create"];
export type RoutineFields = Pick<
  Routine,
  "name" | "cron" | "timezone" | "prompt" | "mode" | "enabled" | "endsAt" | "onlyNotifyOnChange"
>;
export type RoutineDraft = Omit<RoutineFields, "endsAt"> & { endsAt: string };

export function makeRoutineDraft(routine: Routine | null, canEnable: boolean): RoutineDraft {
  return {
    name: routine?.name ?? "",
    cron: routine?.cron ?? "",
    timezone: routine?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC",
    prompt: routine?.prompt ?? "",
    mode: routine?.mode ?? "in_chat",
    enabled: routine?.enabled ?? canEnable,
    ...(routine?.onlyNotifyOnChange && { onlyNotifyOnChange: true }),
    endsAt: routine?.endsAt?.slice(0, 16).replace("T", " ") ?? "",
  };
}

export function parseRoutineDraft(draft: RoutineDraft, routine: Routine | null) {
  const deadline = draft.endsAt.trim();
  let endsAt = null;
  if (deadline && deadline === makeRoutineDraft(routine, false).endsAt) {
    // The editor displays minute precision. Preserve timestamps saved by other clients.
    endsAt = routine?.endsAt ?? null;
  } else if (deadline) {
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(deadline)) return { error: "endsAt" } as const;
    const date = new Date(`${deadline.replace(" ", "T")}:00Z`);
    if (
      !Number.isFinite(date.valueOf()) ||
      date.toISOString().slice(0, 16).replace("T", " ") !== deadline
    ) {
      return { error: "endsAt" } as const;
    }
    endsAt = date.toISOString();
  }
  const cron = draft.cron.trim().replace(/\s+/g, " ");
  if (cron.split(" ").length !== 5 || /\bH(?:\b|\()/i.test(cron)) return { error: "cron" } as const;
  const timezone = draft.timezone.trim();
  if (!/^[a-z][a-z0-9_+/-]*$/i.test(timezone)) return { error: "timezone" } as const;
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    return { error: "timezone" } as const;
  }
  const fields = {
    ...draft,
    name: draft.name.trim(),
    prompt: draft.prompt.trim(),
    cron,
    timezone,
    endsAt,
  };
  if (!routineFields.safeParse(fields).success) return { error: "fields" } as const;
  return { fields } as const;
}

export function changedRoutineFields(
  routine: Routine,
  fields: RoutineFields,
): Partial<RoutineFields> {
  return {
    ...(fields.name !== routine.name && { name: fields.name }),
    ...(fields.cron !== routine.cron && { cron: fields.cron }),
    ...(fields.timezone !== routine.timezone && { timezone: fields.timezone }),
    ...(fields.prompt !== routine.prompt && { prompt: fields.prompt }),
    ...(fields.mode !== routine.mode && { mode: fields.mode }),
    ...(fields.enabled !== routine.enabled && { enabled: fields.enabled }),
    ...(fields.onlyNotifyOnChange !== undefined &&
      fields.onlyNotifyOnChange !== routine.onlyNotifyOnChange && {
        onlyNotifyOnChange: fields.onlyNotifyOnChange,
      }),
    ...(fields.endsAt !== routine.endsAt && { endsAt: fields.endsAt }),
  };
}
