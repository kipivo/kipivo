import { keys } from "@kipivo/client/react";
import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { Badge, Button, Checkbox, Input, Textarea, Select } from "@kipivo/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useAction } from "@kipivo/diff/shared";
import { useConsole } from "@kipivo/blocks";
import {
  RemoveSetting,
  SettingsError,
  SettingsField,
  SettingsListStatus,
  SettingsSection,
  SettingsTime,
  type Bot,
} from "@kipivo/blocks/chat-support";

type Routine = RpcOutput["routines"]["list"][number];

const modeCopy = {
  in_chat: { label: m.routineModeInChat, hint: m.routineModeInChatHint },
  alongside: { label: m.routineModeAlongside, hint: m.routineModeAlongsideHint },
} as const;

export function BotRoutineSettings({ bot }: { bot: Bot }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const cache = useQueryClient();
  const options = client.queries.routines(bot.workspaceId, bot.id);
  const routines = useQuery(options);
  const canEnable = Boolean(bot.defaultProjectId);
  const [editor, setEditor] = useState<Routine | "new" | null>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);

  function refresh() {
    void cache.invalidateQueries({ queryKey: options.queryKey });
    void cache.invalidateQueries({ queryKey: keys.workspaceRoutines(bot.workspaceId) });
  }

  function closeEditor() {
    setEditor(null);
    editTrigger.current?.focus();
  }

  return (
    <SettingsSection
      title={t(m.botSettingsRoutines)}
      description={t(m.botSettingsRoutinesHint)}
      actions={
        <Button
          size="sm"
          variant="primary"
          aria-expanded={editor === "new"}
          onClick={(event) => {
            editTrigger.current = event.currentTarget;
            setEditor("new");
          }}
        >
          {t(m.routineAdd)}
        </Button>
      }
    >
      {editor && (
        <RoutineEditor
          key={editor === "new" ? "new" : editor.id}
          bot={bot}
          routine={editor === "new" ? undefined : editor}
          onCancel={closeEditor}
          onSaved={() => {
            closeEditor();
            refresh();
          }}
        />
      )}
      {!canEnable && <p className="text-sm text-muted-foreground">{t(m.routineProjectRequired)}</p>}
      <SettingsListStatus
        pending={routines.isPending}
        error={routines.error}
        retry={() => void routines.refetch()}
      />
      {routines.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">{t(m.routineEmpty)}</p>
      )}
      {!!routines.data?.length && (
        <ul role="list" className="divide-y divide-border border-y border-border">
          {routines.data.map((routine) => (
            <RoutineRow
              key={routine.id}
              routine={routine}
              canEnable={canEnable}
              editing={editor != null && editor !== "new" && editor.id === routine.id}
              onEdit={(trigger) => {
                editTrigger.current = trigger;
                setEditor(routine);
              }}
              refresh={refresh}
            />
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}

function RoutineEditor({
  bot,
  routine,
  onCancel,
  onSaved,
}: {
  bot: Bot;
  routine?: Routine;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { client } = useConsole();
  const { t } = useLocale();
  const action = useAction();
  const nameInput = useRef<HTMLInputElement>(null);
  const [defaultTimezone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  );
  const existingEnd = routine?.endsAt?.slice(0, 16) ?? "";
  const [mode, setMode] = useState(routine?.mode ?? "alongside");
  useLayoutEffect(() => nameInput.current?.focus(), []);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name")).trim();
    const cron = String(data.get("cron")).trim();
    const timezone = String(data.get("timezone")).trim();
    const prompt = String(data.get("prompt")).trim();
    const end = String(data.get("end"));
    const endsAt = end === existingEnd ? (routine?.endsAt ?? null) : end ? `${end}:00Z` : null;
    const input = {
      name,
      cron,
      timezone,
      prompt,
      mode,
      endsAt,
      enabled: data.has("enabled"),
      onlyNotifyOnChange: data.has("onlyNotifyOnChange"),
    } as const;
    void action.perform(async () => {
      if (routine) {
        await client.rpc.routines.update({
          routineId: routine.id,
          name: name === routine.name ? undefined : name,
          cron: cron === routine.cron ? undefined : cron,
          timezone: timezone === routine.timezone ? undefined : timezone,
          prompt: prompt === routine.prompt ? undefined : prompt,
          mode: mode === routine.mode ? undefined : mode,
          endsAt: endsAt === routine.endsAt ? undefined : endsAt,
          enabled: input.enabled === routine.enabled ? undefined : input.enabled,
          onlyNotifyOnChange: input.onlyNotifyOnChange,
        });
      } else {
        await client.rpc.routines.create({ botId: bot.id, ...input });
      }
      onSaved();
    });
  }

  return (
    <form
      aria-label={t(routine ? m.routineEdit : m.routineAdd)}
      onSubmit={save}
      className="rounded-control border border-border bg-muted/35 p-3.5 sm:p-4"
    >
      <fieldset className="grid min-w-0 gap-4" disabled={action.pending}>
        <SettingsField label={t(m.routineName)}>
          {(props) => (
            <Input
              {...props}
              ref={nameInput}
              name="name"
              maxLength={200}
              defaultValue={routine?.name}
              required
            />
          )}
        </SettingsField>
        <div className="grid gap-4 @md:grid-cols-2">
          <SettingsField label={t(m.routineCron)} hint={t(m.routineCronHint)}>
            {(props) => (
              <Input
                {...props}
                name="cron"
                maxLength={120}
                className="font-mono"
                placeholder="0 9 * * 1-5"
                defaultValue={routine?.cron}
                spellCheck={false}
                pattern={String.raw`\s*\S+(?:\s+\S+){4}\s*`}
                required
              />
            )}
          </SettingsField>
          <SettingsField label={t(m.routineTimezone)} hint={t(m.routineTimezoneHint)}>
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
          </SettingsField>
        </div>
        <SettingsField label={t(m.routinePrompt)}>
          {(props) => (
            <Textarea
              {...props}
              name="prompt"
              rows={3}
              maxLength={32_000}
              defaultValue={routine?.prompt}
              required
            />
          )}
        </SettingsField>
        <div className="grid gap-4 @md:grid-cols-2">
          <SettingsField label={t(m.routineMode)} hint={t(modeCopy[mode].hint)}>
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
          </SettingsField>
          <SettingsField label={t(m.routineEndsAtUtc)}>
            {(props) => (
              <Input
                {...props}
                type="datetime-local"
                name="end"
                max="9999-12-31T23:59"
                defaultValue={existingEnd}
              />
            )}
          </SettingsField>
        </div>
        <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm font-medium">
          <Checkbox
            name="enabled"
            defaultChecked={Boolean(bot.defaultProjectId) && (routine?.enabled ?? true)}
            disabled={!bot.defaultProjectId}
          />
          {t(m.routineEnabled)}
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox name="onlyNotifyOnChange" defaultChecked={routine?.onlyNotifyOnChange} />
          {t(m.routineOnlyNotify)}
        </label>
        <SettingsError error={action.error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onCancel}>{t(m.botSettingsCancel)}</Button>
          <Button type="submit" variant="primary">
            {t(m.botSettingsSave)}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

function RoutineRow({
  routine,
  canEnable,
  editing,
  onEdit,
  refresh,
}: {
  routine: Routine;
  canEnable: boolean;
  editing: boolean;
  onEdit: (trigger: HTMLButtonElement) => void;
  refresh: () => void;
}) {
  const { client } = useConsole();
  const { t } = useLocale();
  const toggle = useAction();
  return (
    <li className="grid gap-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-baseline gap-2">
            <h3 className="text-sm font-semibold wrap-anywhere">{routine.name}</h3>
            <Badge tone={routine.enabled ? "positive" : "neutral"}>
              {t(routine.enabled ? m.routineEnabled : m.routineDisabled)}
            </Badge>
          </div>
          <p className="mt-1 flex flex-wrap gap-x-2 text-sm text-muted-foreground">
            <code className="wrap-anywhere">{routine.cron}</code>
            <span>{routine.timezone}</span>
            <span>{t(modeCopy[routine.mode].label)}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={editing}
            onClick={(event) => onEdit(event.currentTarget)}
          >
            {t(m.routineEdit)}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={toggle.pending || editing || (!routine.enabled && !canEnable)}
            onClick={() =>
              void toggle.perform(async () => {
                await client.rpc.routines.update({
                  routineId: routine.id,
                  enabled: !routine.enabled,
                });
                refresh();
              })
            }
          >
            {t(routine.enabled ? m.routinePause : m.routineEnable)}
          </Button>
          {!editing && (
            <RemoveSetting
              label={t(m.routineRemove)}
              description={t(m.routineRemoveHint)}
              item={routine.name}
              remove={() => client.rpc.routines.remove({ routineId: routine.id })}
              onRemoved={refresh}
            />
          )}
        </div>
      </div>
      {(routine.nextRunAt || routine.lastRunAt || routine.endsAt) && (
        <dl className="grid gap-1 text-sm text-muted-foreground">
          {routine.nextRunAt && (
            <div className="flex flex-wrap gap-x-2">
              <dt>{t(m.routineNextRun)}</dt>
              <dd>
                <SettingsTime value={routine.nextRunAt} timeZone={routine.timezone} />
              </dd>
            </div>
          )}
          {routine.lastRunAt && (
            <div className="flex flex-wrap gap-x-2">
              <dt>{t(m.routineLastRun)}</dt>
              <dd>
                <SettingsTime value={routine.lastRunAt} timeZone={routine.timezone} />
              </dd>
            </div>
          )}
          {routine.endsAt && (
            <div className="flex flex-wrap gap-x-2">
              <dt>{t(m.routineEnds)}</dt>
              <dd>
                <SettingsTime value={routine.endsAt} timeZone={routine.timezone} />
              </dd>
            </div>
          )}
        </dl>
      )}
      <SettingsError error={toggle.error} />
    </li>
  );
}
