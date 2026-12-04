import { useAction } from "@kipivo/diff/shared";
import { useLocale } from "@kipivo/i18n";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import * as m from "@kipivo/i18n/messages";
import { AlertDialog, Badge, Button } from "@kipivo/ui";
import { ArrowUpRight01Icon, Clock01Icon, Delete02Icon, Icon } from "@kipivo/ui/icons";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { consolePaths } from "../console-paths";
import { useConsole } from "./context";
import {
  RoutineRecentReports,
  RoutineScheduleSummary,
  type WorkspaceRoutine,
  type WorkspaceRoutineReport,
} from "./routine-editor-details";
import { RoutineEditorForm, type Bot } from "./routine-editor-form";
import type { RoutineDraft } from "./routine-welcome";

export type { WorkspaceRoutine, WorkspaceRoutineReport } from "./routine-editor-details";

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

        {routine && <RoutineScheduleSummary routine={routine} />}

        {!canEnable && (
          <p className="rounded-control border border-border bg-muted/40 px-3.5 py-2.5 text-sm text-muted-foreground">
            {t(m.routineProjectRequired)}
          </p>
        )}

        <RoutineEditorForm
          bots={bots}
          routine={routine}
          draft={draft}
          nameInput={nameInput}
          botId={botId}
          cron={cron}
          mode={mode}
          defaultTimezone={defaultTimezone}
          existingEnd={existingEnd}
          canEnable={canEnable}
          enabled={enabled}
          onlyNotifyOnChange={onlyNotifyOnChange}
          saving={saveAction.pending}
          error={saveAction.error ?? toggleAction.error}
          onBotChange={handleBotChange}
          onCronChange={setCron}
          onModeChange={setMode}
          onEnabledChange={setEnabled}
          onOnlyNotifyOnChange={setOnlyNotifyOnChange}
          onCancel={onCancel}
          onSave={save}
        />

        {routine && <RoutineRecentReports routine={routine} reports={reports} />}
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
