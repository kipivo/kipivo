import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Action, Body, Field, Section, useCopy } from "../../ui";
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
  { value: "bot", label: "memory.scope.bot", hint: "memory.scope.botHint" },
  { value: "workspace", label: "memory.scope.workspace", hint: "memory.scope.workspaceHint" },
] as const;

export function MemorySettings(props: BotSettingsProps) {
  const [scope, setScope] = useState<MemoryScope>("bot");
  const [locked, setLocked] = useState(false);
  return (
    <>
      <SettingsOptions
        label="memory.scope"
        options={scopes}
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
  const t = useCopy();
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
        <Body tone="muted">{t("memory.contextHint")}</Body>
        {draft === undefined ? (
          <Action
            label={t("memory.add")}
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
              label={t("memory.content")}
              multiline
              maxLength={16_000}
              value={draft}
              onChangeText={setDraft}
            />
            <SettingsError error={create.error} />
            <SettingsActions>
              <Action
                label={t(create.isPending ? "botSettings.saving" : "memory.add")}
                disabled={create.isPending || !draft.trim()}
                onPress={() => create.mutate(draft, { onSuccess: closeEditor })}
              />
              <Action
                label={t("botSettings.cancel")}
                kind="secondary"
                disabled={create.isPending}
                onPress={closeEditor}
              />
            </SettingsActions>
          </>
        )}
      </Section>
      <SettingsList query={query} empty="memory.empty">
        {(memories) =>
          memories.map((memory) => (
            <SettingsItem key={memory.id}>
              <SelectableSetting>{memory.content}</SelectableSetting>
              <SettingsError error={remove.variables === memory.id ? remove.error : null} />
              <SettingsActions>
                <Action
                  label={t(
                    remove.isPending && remove.variables === memory.id
                      ? "botSettings.removing"
                      : "memory.clear",
                  )}
                  kind="secondary"
                  disabled={remove.isPending || draft !== undefined}
                  onPress={() =>
                    confirmRemove(
                      "memory.clear",
                      scope === "workspace" ? "memory.clearWorkspaceHint" : "memory.clearBotHint",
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
