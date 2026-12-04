import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Folder01Icon } from "@kipivo/icons";
import { keys, useProjects } from "@kipivo/client/react";
import { botFields, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { View } from "react-native";
import {
  Action,
  Body,
  Field,
  GroupedCard,
  GroupedRow,
  LoadError,
  Pending,
  Section,
} from "../../ui";
import { SettingsError, type BotSettingsProps } from "./controls";

type Update = RpcInput["bots"]["update"];

export function GeneralSettings({
  client,
  workspaceId,
  botId,
  bot,
}: BotSettingsProps & {
  bot: RpcOutput["bots"]["get"];
}) {
  const { t } = useLocale();
  const cache = useQueryClient();
  const projects = useProjects(client, workspaceId);
  const [name, setName] = useState(bot.name);
  const [rolePrompt, setRolePrompt] = useState(bot.rolePrompt);
  const [projectId, setProjectId] = useState<string | null>(bot.defaultProjectId);
  const [projectsOpen, setProjectsOpen] = useState(false);

  const trimmedName = name.trim();
  const trimmedPrompt = rolePrompt.trim();
  const changed =
    trimmedName !== bot.name ||
    trimmedPrompt !== bot.rolePrompt ||
    projectId !== bot.defaultProjectId;
  const project = projects.data?.find(({ id }) => id === projectId);
  const canSave =
    changed &&
    trimmedName.length > 0 &&
    trimmedPrompt.length > 0 &&
    (!projectId || !projects.isSuccess || !!project);

  const save = useMutation({
    mutationFn: (input: Update) => client.rpc.bots.update(input),
    onSuccess: (updated) => {
      cache.setQueryData(keys.bot(workspaceId, botId), updated);
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      setName(updated.name);
      setRolePrompt(updated.rolePrompt);
      setProjectId(updated.defaultProjectId);
      setProjectsOpen(false);
    },
  });

  function submit() {
    if (!canSave || save.isPending) return;
    save.mutate({
      botId,
      name: trimmedName,
      rolePrompt: trimmedPrompt,
      defaultProjectId: projectId,
    });
  }

  return (
    <Section>
      <Field
        label={t(m.botName)}
        value={name}
        onChangeText={setName}
        maxLength={botFields.shape.name.maxLength ?? 200}
        editable={!save.isPending}
      />
      <Field
        label={t(m.botInstructions)}
        value={rolePrompt}
        onChangeText={setRolePrompt}
        maxLength={botFields.shape.rolePrompt.maxLength ?? 32_000}
        multiline
        editable={!save.isPending}
      />
      <GroupedCard title={t(m.botDefaultProject)}>
        <GroupedRow
          icon={Folder01Icon}
          title={t(m.botDefaultProject)}
          value={project?.name ?? t(m.botNoDefaultProject)}
          last={!projectsOpen}
          onPress={() => setProjectsOpen((open) => !open)}
        />
        {projectsOpen && (
          <>
            <GroupedRow
              title={t(m.botNoDefaultProject)}
              selected={!projectId}
              last={!projects.data?.length && !projects.isPending && !projects.isError}
              onPress={() => {
                setProjectId(null);
                setProjectsOpen(false);
              }}
            />
            {projects.isPending ? (
              <Pending />
            ) : projects.isError ? (
              <LoadError retry={projects.refetch} />
            ) : (
              projects.data.map((item, index) => (
                <GroupedRow
                  key={item.id}
                  title={item.name}
                  detail={item.defaultBranch ?? t(m.projectKindDirectory)}
                  detailLines={1}
                  selected={projectId === item.id}
                  last={index === projects.data.length - 1}
                  onPress={() => {
                    setProjectId(item.id);
                    setProjectsOpen(false);
                  }}
                />
              ))
            )}
          </>
        )}
      </GroupedCard>
      {bot.runtimeMode === "runner_executor" && !projectId && (
        <Body tone="muted">{t(m.botLocalNeedsProject)}</Body>
      )}
      <SettingsError error={save.error} />
      {save.isSuccess && !changed && (
        <View accessibilityLiveRegion="polite">
          <Body tone="muted">{t(m.botUpdated)}</Body>
        </View>
      )}
      <Action
        label={t(save.isPending ? m.botSettingsSaving : m.botSettingsSave)}
        disabled={!canSave || save.isPending}
        onPress={submit}
      />
    </Section>
  );
}
