import { Button, Input, Textarea } from "@kipivo/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useAction, useMessages } from "../shared";
import { useWorkbench } from "../workbench";
import {
  RemoveSetting,
  SettingsError,
  SettingsField,
  SettingsListStatus,
  SettingsSection,
  type Bot,
} from "./shared";

export function WorkspaceSkillSettings({ bot }: { bot: Bot }) {
  const { client } = useWorkbench();
  const { t } = useMessages();
  const cache = useQueryClient();
  const options = client.queries.skills(bot.workspaceId);
  const skills = useQuery(options);
  const [editing, setEditing] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const firstField = useRef<HTMLInputElement>(null);
  const action = useAction();

  useLayoutEffect(() => {
    if (editing) firstField.current?.focus();
  }, [editing]);

  function refresh() {
    void cache.invalidateQueries({ queryKey: options.queryKey });
  }

  function closeEditor() {
    setEditing(false);
    addButton.current?.focus();
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void action.perform(async () => {
      await client.rpc.skills.create({
        workspaceId: bot.workspaceId,
        name: String(data.get("name")).trim(),
        instructions: String(data.get("instructions")).trim(),
      });
      closeEditor();
      refresh();
    });
  }

  return (
    <SettingsSection
      title="botSettings.skills"
      description="botSettings.skillsHint"
      actions={
        <Button
          ref={addButton}
          size="sm"
          variant="primary"
          aria-expanded={editing}
          onClick={() => {
            action.clearError();
            setEditing((open) => !open);
          }}
        >
          {t("skill.add")}
        </Button>
      }
    >
      {editing && (
        <form
          aria-label={t("skill.add")}
          onSubmit={save}
          className="rounded-control border border-line bg-raised/35 p-3.5 sm:p-4"
        >
          <fieldset disabled={action.pending} className="grid min-w-0 gap-4">
            <SettingsField label="skill.name">
              {(props) => (
                <Input {...props} name="name" ref={firstField} required maxLength={200} />
              )}
            </SettingsField>
            <SettingsField label="skill.instructions">
              {(props) => (
                <Textarea {...props} name="instructions" required rows={3} maxLength={16_000} />
              )}
            </SettingsField>
            <SettingsError error={action.error} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button onClick={closeEditor}>{t("botSettings.cancel")}</Button>
              <Button type="submit" variant="primary">
                {t(action.pending ? "botSettings.saving" : "skill.add")}
              </Button>
            </div>
          </fieldset>
        </form>
      )}
      <SettingsListStatus
        pending={skills.isPending}
        error={skills.error}
        retry={() => void skills.refetch()}
      />
      {skills.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("skill.empty")}</p>
      )}
      {!!skills.data?.length && (
        <ul role="list" className="divide-y divide-line border-y border-line">
          {skills.data.map((skill) => (
            <li key={skill.id} className="grid gap-2 py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="min-w-0 text-sm font-semibold wrap-anywhere">{skill.name}</h3>
                <RemoveSetting
                  label="skill.remove"
                  description="skill.removeHint"
                  item={skill.name}
                  remove={() => client.rpc.skills.remove({ skillId: skill.id })}
                  onRemoved={refresh}
                />
              </div>
              <p className="text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground">
                {skill.instructions}
              </p>
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}
