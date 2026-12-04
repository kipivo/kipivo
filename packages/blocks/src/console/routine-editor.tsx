import { useLocale } from "@kipivo/i18n";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { AlertDialog, Badge, Button, Checkbox, Input, Select, Textarea } from "@kipivo/ui";
import { ArrowUpRight01Icon, Clock01Icon, Delete02Icon, Icon } from "@kipivo/ui/icons";
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { consolePaths } from "../console-paths";
import { useAction } from "@kipivo/diff/shared";
import { useConsole } from "./context";
import type { RoutineDraft } from "./routine-welcome";

export type WorkspaceRoutine = RpcOutput["routines"]["listWorkspace"]["routines"][number];
export type WorkspaceRoutineReport = RpcOutput["routines"]["listWorkspace"]["reports"][number];
type Bot = RpcOutput["bots"]["list"][number];

const modeCopy = {
  in_chat: { label: m.routineModeInChat, hint: m.routineModeInChatHint },
  alongside: { label: m.routineModeAlongside, hint: m.routineModeAlongsideHint },
} as const;

const cronPresets = [
  { cron: "0 9 * * 1-5", label: m.routinesPresetWeekdays },
  { cron: "0 9 * * *", label: m.routinesPresetDaily },
  { cron: "0 10 * * 1", label: m.routinesPresetWeeklyMon },
  { cron: "0 */6 * * *", label: m.routinesPresetEvery6h },
] as const;

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (props: { id: string; "aria-describedby"?: string }) => ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="grid min-w-0 gap-1.5">
      <label className="text-sm font-medium text-foreground" htmlFor={id}>
        {label}
      </label>
      {children({ id, "aria-describedby": hintId })}
      {hint && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

function RoutineTimestamp({ value, timeZone }: { value: string; timeZone: string }) {
  const { locale } = useLocale();
  const formatted = (() => {
    try {
      return new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone,
      }).format(new Date(value));
    } catch {
      return new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value));
    }
  })();
  return (
    <time dateTime={value} className="tabular-nums">
      {formatted}
    </time>
  );
}

export function RoutineEditorPanel({
  workspaceId,
  bots,
  routine,
  draft,
  reports,
  onCancel,
  onSaved,
  onDeleted,
}: {
  workspaceId: string;
  bots: readonly Bot[];
  routine?: WorkspaceRoutine;
  draft?: RoutineDraft;
  reports: readonly WorkspaceRoutineReport[];
  onCancel: () => void;
  onSaved: (saved: { id: string; botId: string }) => void;
  onDeleted: (botId: string) => void;
}) {
  const {
    client,
    navigation: { Link },
  } = useConsole();
  const { t, locale } = useLocale();
  const saveAction = useAction();
  const toggleAction = useAction();
  const removeAction = useAction();
  const nameInput = useRef<HTMLInputElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const defaultBot = bots.find((bot) => Boolean(bot.defaultProjectId)) ?? bots[0];
  const [botId, setBotId] = useState(routine?.botId ?? defaultBot?.id ?? "");
  const [cron, setCron] = useState(routine?.cron ?? draft?.cron ?? "0 9 * * 1-5");
  const [mode, setMode] = useState<"alongside" | "in_chat">(routine?.mode ?? "alongside");
  const [defaultTimezone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  );

  const selectedBot = bots.find((bot) => bot.id === (routine?.botId ?? botId));
  const canEnable = Boolean(selectedBot?.defaultProjectId);
  const [enabled, setEnabled] = useState(() =>
    routine ? routine.enabled : Boolean(defaultBot?.defaultProjectId),
  );
  const [onlyNotifyOnChange, setOnlyNotifyOnChange] = useState(
    () => routine?.onlyNotifyOnChange ?? draft?.onlyNotifyOnChange ?? false,
  );
  const [initialSnapshot, setInitialSnapshot] = useState(() =>
    routine
      ? {
          name: routine.name,
          cron: routine.cron,
          timezone: routine.timezone,
          prompt: routine.prompt,
          mode: routine.mode,
          endsAt: routine.endsAt,
          endInput: routine.endsAt?.slice(0, 16) ?? "",
          enabled: routine.enabled,
          onlyNotifyOnChange: Boolean(routine.onlyNotifyOnChange),
        }
      : null,
  );
  const existingEnd = initialSnapshot?.endInput ?? "";

  useLayoutEffect(() => {
    nameInput.current?.focus();
  }, []);

  if (!routine && bots.length === 0) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-4 px-6 py-12 text-center">
        <div className="flex size-11 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground">
          <Icon icon={Clock01Icon} size={20} aria-hidden />
        </div>
        <p className="text-sm text-muted-foreground">{t(m.routinesNoBots)}</p>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            {t(m.routinesBackToTemplates)}
          </Button>
          <Link
            href={consolePaths.bots(workspaceId)}
            className="inline-flex h-8 items-center justify-center rounded-full bg-primary px-3.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            {t(m.routinesCreateBot)}
          </Link>
        </div>
      </div>
    );
  }

  function handleBotChange(nextBotId: string) {
    setBotId(nextBotId);
    const nextBot = bots.find((bot) => bot.id === nextBotId);
    setEnabled(Boolean(nextBot?.defaultProjectId));
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const targetBotId = routine?.botId ?? botId;
    if (!targetBotId) return;
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name")).trim();
    const nextCron = cron.trim();
    const timezone = String(data.get("timezone")).trim();
    const prompt = String(data.get("prompt")).trim();
    const end = String(data.get("end"));
    const initial = initialSnapshot;
    const endsAt = initial && end === initial.endInput ? initial.endsAt : end ? `${end}:00Z` : null;
    const nextEnabled = canEnable && enabled;

    void saveAction.perform(async () => {
      if (routine && initial) {
        const updated = await client.rpc.routines.update({
          routineId: routine.id,
          name: name === initial.name ? undefined : name,
          cron: nextCron === initial.cron ? undefined : nextCron,
          timezone: timezone === initial.timezone ? undefined : timezone,
          prompt: prompt === initial.prompt ? undefined : prompt,
          mode: mode === initial.mode ? undefined : mode,
          endsAt: endsAt === initial.endsAt ? undefined : endsAt,
          enabled: nextEnabled === initial.enabled ? undefined : nextEnabled,
          onlyNotifyOnChange:
            onlyNotifyOnChange === initial.onlyNotifyOnChange ? undefined : onlyNotifyOnChange,
        });
        setInitialSnapshot({
          name: updated.name,
          cron: updated.cron,
          timezone: updated.timezone,
          prompt: updated.prompt,
          mode: updated.mode,
          endsAt: updated.endsAt,
          endInput: updated.endsAt?.slice(0, 16) ?? "",
          enabled: updated.enabled,
          onlyNotifyOnChange: Boolean(updated.onlyNotifyOnChange),
        });
        setEnabled(updated.enabled);
        setOnlyNotifyOnChange(Boolean(updated.onlyNotifyOnChange));
        onSaved({ id: updated.id, botId: routine.botId });
      } else {
        const created = await client.rpc.routines.create({
          botId: targetBotId,
          name,
          cron: nextCron,
          timezone,
          prompt,
          mode,
          endsAt,
          enabled: nextEnabled,
          onlyNotifyOnChange,
        });
        onSaved({ id: created.id, botId: targetBotId });
      }
    });
  }

  function toggleRoutine() {
    if (!routine) return;
    void toggleAction.perform(async () => {
      const updated = await client.rpc.routines.update({
        routineId: routine.id,
        enabled: !routine.enabled,
      });
      setInitialSnapshot((current) =>
        current ? { ...current, enabled: updated.enabled } : current,
      );
      setEnabled(updated.enabled);
      onSaved({ id: updated.id, botId: routine.botId });
    });
  }

  function removeRoutine() {
    if (!routine) return;
    void removeAction.perform(async () => {
      await client.rpc.routines.remove({ routineId: routine.id });
      setConfirmDelete(false);
      onDeleted(routine.botId);
    });
  }

  const botReports = routine ? reports.filter((report) => report.botId === routine.botId) : [];

  return (
    <div className="flex-1 overflow-y-auto px-5 py-6 sm:px-8 sm:py-8">
      <div className="mx-auto grid w-full max-w-2xl gap-6">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold tracking-tight text-foreground">
                {routine ? routine.name : t(m.routineAdd)}
              </h2>
              {routine && (
                <Badge tone={routine.enabled ? "positive" : "neutral"}>
                  {t(routine.enabled ? m.routineEnabled : m.routineDisabled)}
                </Badge>
              )}
            </div>
            {routine && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{routine.botName}</span>
                <code className="font-mono">{routine.cron}</code>
                <span>{routine.timezone}</span>
                <Link
                  href={consolePaths.bot(workspaceId, routine.botId)}
                  className="inline-flex items-center gap-0.5 font-medium text-foreground hover:underline"
                >
                  {t(m.routinesOpenBot)}
                  <Icon icon={ArrowUpRight01Icon} size={13} aria-hidden />
                </Link>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {routine ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={toggleAction.pending || (!routine.enabled && !canEnable)}
                  onClick={toggleRoutine}
                >
                  {t(routine.enabled ? m.routinePause : m.routineEnable)}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => setConfirmDelete(true)}
                >
                  <Icon icon={Delete02Icon} size={15} aria-hidden />
                  {t(m.routineRemove)}
                </Button>
              </>
            ) : (
              <Button size="sm" variant="ghost" onClick={onCancel}>
                {t(m.routinesBackToTemplates)}
              </Button>
            )}
          </div>
        </header>

        {routine && (routine.nextRunAt || routine.lastRunAt || routine.endsAt) && (
          <dl className="grid gap-3 rounded-control border border-border bg-muted/30 px-4 py-3 text-xs sm:grid-cols-3">
            {routine.nextRunAt && (
              <div>
                <dt className="text-muted-foreground">{t(m.routineNextRun)}</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  <RoutineTimestamp value={routine.nextRunAt} timeZone={routine.timezone} />
                </dd>
              </div>
            )}
            {routine.lastRunAt && (
              <div>
                <dt className="text-muted-foreground">{t(m.routineLastRun)}</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  <RoutineTimestamp value={routine.lastRunAt} timeZone={routine.timezone} />
                </dd>
              </div>
            )}
            {routine.endsAt && (
              <div>
                <dt className="text-muted-foreground">{t(m.routineEnds)}</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  <RoutineTimestamp value={routine.endsAt} timeZone={routine.timezone} />
                </dd>
              </div>
            )}
          </dl>
        )}

        {!canEnable && (
          <p className="rounded-control border border-border bg-muted/40 px-3.5 py-2.5 text-sm text-muted-foreground">
            {t(m.routineProjectRequired)}
          </p>
        )}

        <form aria-label={t(routine ? m.routineEdit : m.routineAdd)} onSubmit={save}>
          <fieldset className="grid min-w-0 gap-4" disabled={saveAction.pending}>
            {!routine && (
              <Field label={t(m.routinesBotLabel)}>
                {(props) => (
                  <Select
                    {...props}
                    name="botId"
                    value={botId}
                    placeholder={t(m.routinesBotPlaceholder)}
                    items={bots.map((bot) => ({ value: bot.id, label: bot.name }))}
                    onValueChange={handleBotChange}
                  />
                )}
              </Field>
            )}

            <Field label={t(m.routineName)}>
              {(props) => (
                <Input
                  {...props}
                  ref={nameInput}
                  name="name"
                  maxLength={200}
                  defaultValue={routine?.name ?? draft?.name ?? ""}
                  required
                />
              )}
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t(m.routineCron)} hint={t(m.routineCronHint)}>
                {(props) => (
                  <div className="grid gap-2">
                    <Input
                      {...props}
                      name="cron"
                      maxLength={120}
                      className="font-mono"
                      placeholder="0 9 * * 1-5"
                      value={cron}
                      onChange={(event) => setCron(event.target.value)}
                      spellCheck={false}
                      pattern={String.raw`\s*\S+(?:\s+\S+){4}\s*`}
                      required
                    />
                    <div className="flex flex-wrap gap-1.5">
                      {cronPresets.map((preset) => {
                        const active = cron.trim() === preset.cron;
                        return (
                          <button
                            key={preset.cron}
                            type="button"
                            onClick={() => setCron(preset.cron)}
                            className={`rounded-full px-2.5 py-1 text-xs transition-colors ${
                              active
                                ? "bg-foreground text-background font-medium"
                                : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
                            }`}
                          >
                            {t(preset.label)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </Field>

              <Field label={t(m.routineTimezone)} hint={t(m.routineTimezoneHint)}>
                {(props) => (
                  <Input
                    {...props}
                    name="timezone"
                    maxLength={100}
                    defaultValue={routine?.timezone ?? defaultTimezone}
                    spellCheck={false}
                    required
                  />
                )}
              </Field>
            </div>

            <Field label={t(m.routinePrompt)}>
              {(props) => (
                <Textarea
                  {...props}
                  name="prompt"
                  rows={4}
                  maxLength={32_000}
                  defaultValue={routine?.prompt ?? draft?.prompt ?? ""}
                  required
                />
              )}
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t(m.routineMode)} hint={t(modeCopy[mode].hint)}>
                {(props) => (
                  <Select
                    {...props}
                    name="mode"
                    value={mode}
                    items={[
                      { value: "alongside", label: t(modeCopy.alongside.label) },
                      { value: "in_chat", label: t(modeCopy.in_chat.label) },
                    ]}
                    onValueChange={setMode}
                  />
                )}
              </Field>
              <Field label={t(m.routineEndsAtUtc)}>
                {(props) => (
                  <Input
                    {...props}
                    type="datetime-local"
                    name="end"
                    max="9999-12-31T23:59"
                    defaultValue={existingEnd}
                  />
                )}
              </Field>
            </div>

            <div className="grid gap-2.5 pt-1">
              <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm font-medium text-foreground">
                <Checkbox
                  name="enabled"
                  checked={canEnable && enabled}
                  disabled={!canEnable}
                  onCheckedChange={(next) => setEnabled(Boolean(next))}
                />
                {t(m.routineEnabled)}
              </label>
              <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm text-foreground">
                <Checkbox
                  name="onlyNotifyOnChange"
                  checked={onlyNotifyOnChange}
                  onCheckedChange={(next) => setOnlyNotifyOnChange(Boolean(next))}
                />
                {t(m.routineOnlyNotify)}
              </label>
            </div>

            {(saveAction.error != null || toggleAction.error != null) && (
              <p role="alert" className="text-sm text-destructive">
                {actionErrorMessage(saveAction.error ?? toggleAction.error, locale)}
              </p>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={onCancel}>
                {t(m.botSettingsCancel)}
              </Button>
              <Button type="submit" variant="primary" disabled={!routine && !botId}>
                {t(m.botSettingsSave)}
              </Button>
            </div>
          </fieldset>
        </form>

        {routine && botReports.length > 0 && (
          <section className="grid gap-2.5 border-t border-border pt-5">
            <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t(m.routinesBotRecentReports, { name: routine.botName })}
            </h3>
            <ul role="list" className="grid gap-2">
              {botReports.slice(0, 5).map((report) => (
                <li
                  key={report.id}
                  className="rounded-control border border-border bg-card px-3.5 py-2.5 text-sm"
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{report.botName}</span>
                    <RoutineTimestamp value={report.createdAt} timeZone={routine.timezone} />
                  </div>
                  <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                    {report.summary}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      {routine && (
        <AlertDialog
          title={t(m.routineRemove)}
          description={t(m.routineRemoveHint)}
          open={confirmDelete}
          onOpenChange={(open) => {
            if (!removeAction.pending) setConfirmDelete(open);
          }}
        >
          {removeAction.error != null && (
            <p role="alert" className="text-sm text-destructive">
              {actionErrorMessage(removeAction.error, locale)}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={removeAction.pending}
              onClick={() => setConfirmDelete(false)}
            >
              {t(m.botSettingsCancel)}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={removeAction.pending}
              onClick={removeRoutine}
            >
              {t(m.routineRemove)}
            </Button>
          </div>
        </AlertDialog>
      )}
    </div>
  );
}
