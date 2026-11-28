import type { RpcInput } from "@kipivo/protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Action, Badge, Body, Heading, Section, useCopy } from "../../ui";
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

export function RoutineSettings({
  client,
  workspaceId,
  botId,
  canEnable,
}: BotSettingsProps & { canEnable: boolean }) {
  const t = useCopy();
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
        <Body tone="muted">{t("botSettings.routinesHint")}</Body>
        {!canEnable && <Body tone="muted">{t("routine.projectRequired")}</Body>}
        <Action
          label={t("routine.add")}
          disabled={busy}
          onPress={() => {
            save.reset();
            setEditing(null);
          }}
        />
      </Section>
      <SettingsList query={query} empty="routine.empty">
        {(routines) =>
          routines.map((routine) => (
            <SettingsItem key={routine.id}>
              <Heading>{routine.name}</Heading>
              <SettingsActions>
                <Badge
                  label={t(routine.enabled ? "routine.enabled" : "routine.disabled")}
                  tone={routine.enabled ? "positive" : "muted"}
                />
                <Badge label={t(`routine.mode.${routine.mode}`)} />
              </SettingsActions>
              <Body tone="muted">
                {routine.cron} · {routine.timezone}
              </Body>
              <SelectableSetting>{routine.prompt}</SelectableSetting>
              {routine.nextRunAt && (
                <SettingsDate
                  label="routine.nextRun"
                  iso={routine.nextRunAt}
                  timeZone={routine.timezone}
                />
              )}
              {routine.lastRunAt && (
                <SettingsDate
                  label="routine.lastRun"
                  iso={routine.lastRunAt}
                  timeZone={routine.timezone}
                />
              )}
              {routine.endsAt && (
                <SettingsDate
                  label="routine.ends"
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
                  label={t("botSettings.edit")}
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
                      ? "botSettings.saving"
                      : routine.enabled
                        ? "routine.pause"
                        : "routine.enable",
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
                      ? "botSettings.removing"
                      : "routine.remove",
                  )}
                  kind="secondary"
                  disabled={busy}
                  onPress={() =>
                    confirmRemove("routine.remove", "routine.removeHint", () =>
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
