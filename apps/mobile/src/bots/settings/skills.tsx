import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { maxSkillInstructions } from "@kipivo/protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Action, Body, Field, Heading, Section } from "../../ui";
import {
  SelectableSetting,
  SettingsActions,
  SettingsError,
  SettingsItem,
  SettingsList,
  useConfirmRemove,
  useSettingsMutation,
  type BotSettingsProps,
} from "./controls";

type SkillDraft = { name: string; instructions: string };

export function SkillSettings({
  client,
  workspaceId,
}: Pick<BotSettingsProps, "client" | "workspaceId">) {
  const { t } = useLocale();
  const confirmRemove = useConfirmRemove();
  const [draft, setDraft] = useState<SkillDraft>();
  const [source, setSource] = useState<string>();
  const query = useQuery(client.queries.skills(workspaceId));
  const create = useSettingsMutation(workspaceId, ({ name, instructions }: SkillDraft) =>
    client.rpc.skills.create({ workspaceId, name: name.trim(), instructions: instructions.trim() }),
  );
  const remove = useSettingsMutation(workspaceId, (skillId: string) =>
    client.rpc.skills.remove({ skillId }),
  );
  const importSkill = useSettingsMutation(workspaceId, (input: string) =>
    client.rpc.skills.import({ workspaceId, source: input.trim() }),
  );

  return (
    <>
      <Section>
        <Body tone="muted">{t(m.botSettingsSkillsHint)}</Body>
        {!draft ? (
          <Action
            label={t(m.skillAdd)}
            disabled={remove.isPending}
            onPress={() => {
              create.reset();
              setDraft({ name: "", instructions: "" });
            }}
          />
        ) : (
          <>
            <Field
              editable={!create.isPending}
              label={t(m.skillName)}
              maxLength={200}
              value={draft.name}
              onChangeText={(name) => setDraft({ ...draft, name })}
            />
            <Field
              editable={!create.isPending}
              label={t(m.skillInstructions)}
              multiline
              maxLength={maxSkillInstructions}
              value={draft.instructions}
              onChangeText={(instructions) => setDraft({ ...draft, instructions })}
            />
            <SettingsError error={create.error} />
            <SettingsActions>
              <Action
                label={t(create.isPending ? m.botSettingsSaving : m.skillAdd)}
                disabled={create.isPending || !draft.name.trim() || !draft.instructions.trim()}
                onPress={() => create.mutate(draft, { onSuccess: () => setDraft(undefined) })}
              />
              <Action
                label={t(m.botSettingsCancel)}
                kind="secondary"
                disabled={create.isPending}
                onPress={() => setDraft(undefined)}
              />
            </SettingsActions>
          </>
        )}
      </Section>
      <Section title={t(m.skillImportTitle)}>
        <Body tone="muted">{t(m.skillImportHint)}</Body>
        <Field
          label={t(m.skillImportSource)}
          value={source ?? ""}
          onChangeText={setSource}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!importSkill.isPending}
          maxLength={2000}
        />
        <SettingsError error={importSkill.error} />
        {importSkill.isSuccess && <Body>{t(m.skillImportSuccess)}</Body>}
        <Action
          kind="secondary"
          label={t(importSkill.isPending ? m.skillImportPending : m.skillImportAction)}
          disabled={importSkill.isPending || !source?.trim()}
          onPress={() => {
            if (source) importSkill.mutate(source, { onSuccess: () => setSource("") });
          }}
        />
      </Section>
      <SettingsList query={query} empty={t(m.skillEmpty)}>
        {(skills) =>
          skills.map((skill) => (
            <SettingsItem key={skill.id}>
              <Heading>{skill.name}</Heading>
              <SelectableSetting>{skill.instructions}</SelectableSetting>
              <SettingsError error={remove.variables === skill.id ? remove.error : null} />
              <SettingsActions>
                <Action
                  label={t(
                    remove.isPending && remove.variables === skill.id
                      ? m.botSettingsRemoving
                      : m.skillRemove,
                  )}
                  kind="secondary"
                  disabled={remove.isPending || !!draft}
                  onPress={() =>
                    confirmRemove(t(m.skillRemove), t(m.skillRemoveHint), () =>
                      remove.mutate(skill.id),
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
