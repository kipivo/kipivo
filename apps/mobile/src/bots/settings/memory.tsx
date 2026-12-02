import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Action, Body, Field, Section } from "../../ui";
import {
  SelectableSetting,
  SettingsActions,
  SettingsError,
  SettingsItem,
  SettingsList,
  SettingsOptions,
  useConfirmRemove,
  useSettingsMutation,
  type BotSettingsProps,
} from "./controls";
import { newMemory, visibleMemories, type MemoryScope } from "./scoped-memory";

const scopes = [
  { value: "bot", label: m.memoryScopeBot, hint: m.memoryScopeBotHint },
  { value: "workspace", label: m.memoryScopeWorkspace, hint: m.memoryScopeWorkspaceHint },
] as const;

export function MemorySettings(props: BotSettingsProps) {
  const { t } = useLocale();
  const [scope, setScope] = useState<MemoryScope>("bot");
  const [locked, setLocked] = useState(false);
  return (
    <>
      <SettingsOptions
        label={t(m.memoryScope)}
        options={scopes.map(({ value, label, hint }) => ({
          value,
          label: t(label),
          hint: t(hint),
        }))}
        value={scope}
        disabled={locked}
        onChange={setScope}
      />
      <MemoryScopePanel key={scope} {...props} scope={scope} lockScope={setLocked} />
    </>
  );
}

export function MemoryScopePanel({
  client,
  workspaceId,
  botId,
  scope,
  lockScope,
}: Omit<BotSettingsProps, "botId"> & {
  botId?: string;
  scope: MemoryScope;
  lockScope?: (lock: boolean) => void;
}) {
  const { t } = useLocale();
  const confirmRemove = useConfirmRemove();
  const [draft, setDraft] = useState<string>();
  const context = { workspaceId, botId, scope };
  const query = useQuery({
    ...client.queries.memories(workspaceId, botId),
    select: (rows) => visibleMemories(rows, context),
  });
  const create = useSettingsMutation(workspaceId, (value: string) =>
    client.rpc.memories.create(newMemory(context, value)),
  );
  const remove = useSettingsMutation(workspaceId, (memoryId: string) =>
    client.rpc.memories.remove({ memoryId }),
  );

  function closeEditor() {
    setDraft(undefined);
    lockScope?.(false);
  }

  return (
    <>
      <Section>
        <Body tone="muted">{t(m.memoryContextHint)}</Body>
        {draft === undefined ? (
          <Action
            label={t(m.memoryAdd)}
            disabled={remove.isPending}
            onPress={() => {
              create.reset();
              setDraft("");
              lockScope?.(true);
            }}
          />
        ) : (
          <>
            <Field
              editable={!create.isPending}
              label={t(m.memoryContent)}
              multiline
              maxLength={16_000}
              value={draft}
              onChangeText={setDraft}
            />
            <SettingsError error={create.error} />
            <SettingsActions>
              <Action
                label={t(create.isPending ? m.botSettingsSaving : m.memoryAdd)}
                disabled={create.isPending || !draft.trim()}
                onPress={() => create.mutate(draft, { onSuccess: closeEditor })}
              />
              <Action
                label={t(m.botSettingsCancel)}
                kind="secondary"
                disabled={create.isPending}
                onPress={closeEditor}
              />
            </SettingsActions>
          </>
        )}
      </Section>
      <SettingsList query={query} empty={t(m.memoryEmpty)}>
        {(memories) =>
          memories.map((memory) => (
            <SettingsItem key={memory.id}>
              <SelectableSetting>{memory.content}</SelectableSetting>
              <SettingsError error={remove.variables === memory.id ? remove.error : null} />
              <SettingsActions>
                <Action
                  label={t(
                    remove.isPending && remove.variables === memory.id
                      ? m.botSettingsRemoving
                      : m.memoryClear,
                  )}
                  kind="secondary"
                  disabled={remove.isPending || draft !== undefined}
                  onPress={() =>
                    confirmRemove(
                      t(m.memoryClear),
                      t(scope === "workspace" ? m.memoryClearWorkspaceHint : m.memoryClearBotHint),
                      () => remove.mutate(memory.id),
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
