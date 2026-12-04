import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { maxSkillInstructions, type RpcOutput } from "@kipivo/protocol";
import { Button, Checkbox, Input, Textarea, Select } from "@kipivo/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useAction } from "@kipivo/diff/shared";
import { useConsole } from "@kipivo/blocks";
import { SkillImport } from "./skill-import";
import {
  RemoveSetting,
  SettingsError,
  SettingsField,
  SettingsListStatus,
  SettingsSection,
  type Bot,
} from "@kipivo/blocks/chat-support";

export function WorkspaceSkillSettings({ bot }: { bot: Bot }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const cache = useQueryClient();
  const options = client.queries.skills(bot.workspaceId);
  const skills = useQuery(options);
  const available = useQuery(client.queries.workspaces());
  const [editing, setEditing] = useState<RpcOutput["skills"]["list"][number] | true | false>(false);
  const target = typeof editing === "object" ? editing : undefined;
  const [allSpaces, setAllSpaces] = useState(false);
  const shareable = available.data?.filter(({ role }) => role !== "member") ?? [];
  const anchor = available.data?.find(({ id }) => id === (target?.workspaceId ?? bot.workspaceId));
  const canShareAll = anchor?.isPersonal !== false;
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
      const fields = {
        name: String(data.get("name")).trim(),
        instructions: String(data.get("instructions")).trim(),
        ...(target?.createdByBotId || shareable.length < 2
          ? {}
          : {
              availability: allSpaces ? ("all_workspaces" as const) : ("selected" as const),
              workspaceIds: allSpaces ? [] : data.getAll("workspace").map(String),
            }),
      };
      if (target) await client.rpc.skills.update({ ...fields, skillId: target.id });
      else await client.rpc.skills.create({ ...fields, workspaceId: bot.workspaceId });
      closeEditor();
      refresh();
    });
  }

  return (
    <SettingsSection
      title={t(m.botSettingsSkills)}
      description={t(m.botSettingsSkillsHint)}
      actions={
        <Button
          ref={addButton}
          size="sm"
          variant="primary"
          aria-expanded={!!editing}
          onClick={() => {
            action.clearError();
            setAllSpaces(false);
            setEditing((open) => !open);
          }}
        >
          {t(m.skillAdd)}
        </Button>
      }
    >
      {editing && (
        <form
          key={target?.id ?? "new"}
          aria-label={t(target ? m.skillEdit : m.skillAdd)}
          onSubmit={save}
          className="rounded-control border border-border bg-muted/35 p-3.5 sm:p-4"
        >
          <fieldset disabled={action.pending} className="grid min-w-0 gap-4">
            <SettingsField label={t(m.skillName)}>
              {(props) => (
                <Input
                  {...props}
                  defaultValue={target?.name}
                  name="name"
                  ref={firstField}
                  required
                  maxLength={200}
                />
              )}
            </SettingsField>
            <SettingsField label={t(m.skillInstructions)}>
              {(props) => (
                <Textarea
                  {...props}
                  defaultValue={target?.instructions}
                  name="instructions"
                  required
                  rows={3}
                  maxLength={maxSkillInstructions}
                />
              )}
            </SettingsField>
            {!target?.createdByBotId && shareable.length > 1 && (
              <>
                <SettingsField label={t(m.mcpAvailability)}>
                  {(props) => (
                    <Select
                      {...props}
                      value={allSpaces ? "all" : "selected"}
                      items={[
                        { value: "selected", label: t(m.mcpSelectedSpaces) },
                        ...(canShareAll ? [{ value: "all", label: t(m.mcpAllSpaces) }] : []),
                      ]}
                      onValueChange={(value) => setAllSpaces(value === "all")}
                    />
                  )}
                </SettingsField>
                {!allSpaces && (
                  <fieldset className="grid gap-2">
                    <legend>{t(m.mcpSelectedSpaces)}</legend>
                    {shareable.map((workspace) => {
                      const anchor = workspace.id === (target?.workspaceId ?? bot.workspaceId);
                      return (
                        <label
                          key={workspace.id}
                          className="flex cursor-pointer items-center gap-2"
                        >
                          <Checkbox
                            name="workspace"
                            value={workspace.id}
                            disabled={anchor}
                            defaultChecked={anchor || target?.workspaceIds?.includes(workspace.id)}
                          />
                          {workspace.name}
                        </label>
                      );
                    })}
                  </fieldset>
                )}
              </>
            )}
            <SettingsError error={action.error} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button onClick={closeEditor}>{t(m.botSettingsCancel)}</Button>
              <Button type="submit" variant="primary">
                {t(action.pending ? m.botSettingsSaving : target ? m.skillSave : m.skillAdd)}
              </Button>
            </div>
          </fieldset>
        </form>
      )}
      <SkillImport key={bot.workspaceId} workspaceId={bot.workspaceId} onImported={refresh} />
      <SettingsListStatus
        pending={skills.isPending}
        error={skills.error}
        retry={() => void skills.refetch()}
      />
      {skills.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">{t(m.skillEmpty)}</p>
      )}
      {!!skills.data?.length && (
        <ul role="list" className="divide-y divide-border border-y border-border">
          {skills.data.map((skill) => (
            <li key={skill.id} className="grid gap-2 py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="min-w-0 text-sm font-semibold wrap-anywhere">{skill.name}</h3>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    action.clearError();
                    setAllSpaces(skill.availability === "all_workspaces");
                    setEditing(skill);
                  }}
                >
                  {t(m.skillEdit)}
                </Button>
                <RemoveSetting
                  label={t(m.skillRemove)}
                  description={t(m.skillRemoveHint)}
                  item={skill.name}
                  remove={() => client.rpc.skills.remove({ skillId: skill.id })}
                  onRemoved={refresh}
                />
              </div>
              {skill.description && (
                <p className="text-sm wrap-anywhere text-muted-foreground">{skill.description}</p>
              )}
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
