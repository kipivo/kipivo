import { useLocale } from "@kipivo/i18n";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { Button, Checkbox, Input, Select, Textarea } from "@kipivo/ui";
import { useId, type FormEvent, type ReactNode, type RefObject } from "react";
import type { WorkspaceRoutine } from "./routine-editor-details";
import type { RoutineDraft } from "./routine-welcome";

export type Bot = RpcOutput["bots"]["list"][number];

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

export function RoutineEditorForm({
  bots,
  routine,
  draft,
  nameInput,
  botId,
  cron,
  mode,
  defaultTimezone,
  existingEnd,
  canEnable,
  enabled,
  onlyNotifyOnChange,
  saving,
  error,
  onBotChange,
  onCronChange,
  onModeChange,
  onEnabledChange,
  onOnlyNotifyOnChange,
  onCancel,
  onSave,
}: {
  bots: readonly Bot[];
  routine?: WorkspaceRoutine;
  draft?: RoutineDraft;
  nameInput: RefObject<HTMLInputElement | null>;
  botId: string;
  cron: string;
  mode: WorkspaceRoutine["mode"];
  defaultTimezone: string;
  existingEnd: string;
  canEnable: boolean;
  enabled: boolean;
  onlyNotifyOnChange: boolean;
  saving: boolean;
  error: unknown;
  onBotChange: (botId: string) => void;
  onCronChange: (cron: string) => void;
  onModeChange: (mode: WorkspaceRoutine["mode"]) => void;
  onEnabledChange: (enabled: boolean) => void;
  onOnlyNotifyOnChange: (onlyNotifyOnChange: boolean) => void;
  onCancel: () => void;
  onSave: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const { t, locale } = useLocale();

  return (
    <form aria-label={t(routine ? m.routineEdit : m.routineAdd)} onSubmit={onSave}>
      <fieldset className="grid min-w-0 gap-4" disabled={saving}>
        {!routine && (
          <Field label={t(m.routinesBotLabel)}>
            {(props) => (
              <Select
                {...props}
                name="botId"
                value={botId}
                placeholder={t(m.routinesBotPlaceholder)}
                items={bots.map((bot) => ({ value: bot.id, label: bot.name }))}
                onValueChange={onBotChange}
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
                  onChange={(event) => onCronChange(event.target.value)}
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
                        onClick={() => onCronChange(preset.cron)}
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
                onValueChange={onModeChange}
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
              onCheckedChange={(next) => onEnabledChange(Boolean(next))}
            />
            {t(m.routineEnabled)}
          </label>
          <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm text-foreground">
            <Checkbox
              name="onlyNotifyOnChange"
              checked={onlyNotifyOnChange}
              onCheckedChange={(next) => onOnlyNotifyOnChange(Boolean(next))}
            />
            {t(m.routineOnlyNotify)}
          </label>
        </div>

        {error != null && (
          <p role="alert" className="text-sm text-destructive">
            {actionErrorMessage(error, locale)}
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
  );
}
