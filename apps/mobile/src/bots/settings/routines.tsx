import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcInput } from "@kipivo/protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Action, Badge, Body, Heading, Section } from "../../ui";
import {
  SelectableSetting,
  SettingsActions,
  SettingsDate,
  SettingsError,
  SettingsItem,
  SettingsList,
  useConfirmRemove,
  useSettingsMutation,
  type BotSettingsProps,
} from "./controls";
import { changedRoutineFields, type Routine, type RoutineFields } from "./routine-draft";
import { RoutineEditor } from "./routine-editor";

const modeLabels = {
  in_chat: m.routineModeInChat,
  alongside: m.routineModeAlongside,
};

export function RoutineSettings({
  client,
  workspaceId,
  botId,
  canEnable,
}: BotSettingsProps & { canEnable: boolean }) {
  const { t } = useLocale();
  const confirmRemove = useConfirmRemove();
  const [editing, setEditing] = useState<Routine | null | undefined>();
  const query = useQuery(client.queries.routines(workspaceId, botId));
  const save = useSettingsMutation(workspaceId, (fields: RoutineFields) =>
    editing
      ? client.rpc.routines.update({
          routineId: editing.id,
          ...changedRoutineFields(editing, fields),
        })
      : client.rpc.routines.create({ botId, ...fields }),
  );
  const update = useSettingsMutation(workspaceId, (input: RpcInput["routines"]["update"]) =>
    client.rpc.routines.update(input),
  );
  const remove = useSettingsMutation(workspaceId, (routineId: string) =>
    client.rpc.routines.remove({ routineId }),
  );
  const busy = update.isPending || remove.isPending;

  if (editing !== undefined) {
    return (
      <RoutineEditor
        key={editing?.id ?? "new"}
        routine={editing}
        canEnable={canEnable}
        busy={save.isPending}
        error={save.error}
        onSave={(fields) => {
          if (editing && !Object.keys(changedRoutineFields(editing, fields)).length)
            setEditing(undefined);
          else save.mutate(fields, { onSuccess: () => setEditing(undefined) });
        }}
        onCancel={() => {
          save.reset();
          setEditing(undefined);
        }}
      />
    );
  }

  return (
    <>
      <Section>
        <Body tone="muted">{t(m.botSettingsRoutinesHint)}</Body>
        {!canEnable && <Body tone="muted">{t(m.routineProjectRequired)}</Body>}
        <Action
          label={t(m.routineAdd)}
          disabled={busy}
          onPress={() => {
            save.reset();
            setEditing(null);
          }}
        />
      </Section>
      <SettingsList query={query} empty={t(m.routineEmpty)}>
        {(routines) =>
          routines.map((routine) => (
            <SettingsItem key={routine.id}>
              <Heading>{routine.name}</Heading>
              <SettingsActions>
                <Badge
                  label={t(routine.enabled ? m.routineEnabled : m.routineDisabled)}
                  tone={routine.enabled ? "positive" : "muted"}
                />
                <Badge label={t(modeLabels[routine.mode])} />
              </SettingsActions>
              <Body tone="muted">
                {routine.cron} · {routine.timezone}
              </Body>
              <SelectableSetting>{routine.prompt}</SelectableSetting>
              {routine.nextRunAt && (
                <SettingsDate
                  label={t(m.routineNextRun)}
                  iso={routine.nextRunAt}
                  timeZone={routine.timezone}
                />
              )}
              {routine.lastRunAt && (
                <SettingsDate
                  label={t(m.routineLastRun)}
                  iso={routine.lastRunAt}
                  timeZone={routine.timezone}
                />
              )}
              {routine.endsAt && (
                <SettingsDate
                  label={t(m.routineEnds)}
                  iso={routine.endsAt}
                  timeZone={routine.timezone}
                />
              )}
              <SettingsError
                error={update.variables?.routineId === routine.id ? update.error : null}
              />
              <SettingsError error={remove.variables === routine.id ? remove.error : null} />
              <SettingsActions>
                <Action
                  label={t(m.botSettingsEdit)}
                  kind="secondary"
                  disabled={busy}
                  onPress={() => {
                    save.reset();
                    setEditing(routine);
                  }}
                />
                <Action
                  label={t(
                    update.isPending && update.variables.routineId === routine.id
                      ? m.botSettingsSaving
                      : routine.enabled
                        ? m.routinePause
                        : m.routineEnable,
                  )}
                  kind="secondary"
                  disabled={busy || (!routine.enabled && !canEnable)}
                  onPress={() =>
                    update.mutate({ routineId: routine.id, enabled: !routine.enabled })
                  }
                />
                <Action
                  label={t(
                    remove.isPending && remove.variables === routine.id
                      ? m.botSettingsRemoving
                      : m.routineRemove,
                  )}
                  kind="secondary"
                  disabled={busy}
                  onPress={() =>
                    confirmRemove(t(m.routineRemove), t(m.routineRemoveHint), () =>
                      remove.mutate(routine.id),
                    )
                  }
                />
              </SettingsActions>
            </SettingsItem>
          ))
        }
      </SettingsList>
    </>
  );
}
