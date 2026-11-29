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

export function SkillSettings({ client, workspaceId }: BotSettingsProps) {
  const t = useCopy();
  const confirmRemove = useConfirmRemove();
  const [draft, setDraft] = useState<SkillDraft>();
  const query = useQuery(client.queries.skills(workspaceId));
  const create = useSettingsMutation(workspaceId, ({ name, instructions }: SkillDraft) =>
    client.rpc.skills.create({ workspaceId, name: name.trim(), instructions: instructions.trim() }),
  );
  const remove = useSettingsMutation(workspaceId, (skillId: string) =>
    client.rpc.skills.remove({ skillId }),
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
