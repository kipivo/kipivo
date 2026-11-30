import { maxSkillInstructions } from "@kipivo/protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Action, Body, Field, Heading, Section, useCopy } from "../../ui";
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
  const t = useCopy();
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
        <Body tone="muted">{t("botSettings.skillsHint")}</Body>
        {!draft ? (
          <Action
            label={t("skill.add")}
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
              label={t("skill.name")}
              maxLength={200}
              value={draft.name}
              onChangeText={(name) => setDraft({ ...draft, name })}
            />
            <Field
              editable={!create.isPending}
              label={t("skill.instructions")}
              multiline
              maxLength={maxSkillInstructions}
              value={draft.instructions}
              onChangeText={(instructions) => setDraft({ ...draft, instructions })}
            />
            <SettingsError error={create.error} />
            <SettingsActions>
              <Action
                label={t(create.isPending ? "botSettings.saving" : "skill.add")}
                disabled={create.isPending || !draft.name.trim() || !draft.instructions.trim()}
                onPress={() => create.mutate(draft, { onSuccess: () => setDraft(undefined) })}
              />
              <Action
                label={t("botSettings.cancel")}
                kind="secondary"
                disabled={create.isPending}
                onPress={() => setDraft(undefined)}
              />
            </SettingsActions>
          </>
        )}
      </Section>
      <Section title={t("skill.importTitle")}>
        <Body tone="muted">{t("skill.importHint")}</Body>
        <Field
          label={t("skill.importSource")}
          value={source ?? ""}
          onChangeText={setSource}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!importSkill.isPending}
          maxLength={2000}
        />
        <SettingsError error={importSkill.error} />
        {importSkill.isSuccess && <Body>{t("skill.importSuccess")}</Body>}
        <Action
          kind="secondary"
          label={t(importSkill.isPending ? "skill.importPending" : "skill.importAction")}
          disabled={importSkill.isPending || !source?.trim()}
          onPress={() => {
            if (source) importSkill.mutate(source, { onSuccess: () => setSource("") });
          }}
        />
      </Section>
      <SettingsList query={query} empty="skill.empty">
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
                      ? "botSettings.removing"
                      : "skill.remove",
                  )}
                  kind="secondary"
                  disabled={remove.isPending || !!draft}
                  onPress={() =>
                    confirmRemove("skill.remove", "skill.removeHint", () => remove.mutate(skill.id))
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
