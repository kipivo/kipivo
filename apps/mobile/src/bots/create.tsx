import { keys, useProjects, useRunners } from "@kipivo/client/react";
import { botFields, type RpcInput } from "@kipivo/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { useSession } from "../session";
import { Action, Body, Field, LoadError, Pending, Row, Section, useCopy } from "../ui";
import { SettingsError } from "./settings/controls";

export function CreateBot({ cancel, done }: { cancel: () => void; done: () => void }) {
  const { client, workspaceId } = useSession();
  const router = useRouter();
  const cache = useQueryClient();
  const t = useCopy();
  const projects = useProjects(client, workspaceId);
  const runners = useRunners(client, workspaceId);
  const [name, setName] = useState("");
  const [rolePrompt, setRolePrompt] = useState("");
  const [executor, setExecutor] = useState<string>();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const submitting = useRef(false);
  const project = projects.data?.find(({ id }) => id === projectId);
  const choices = [
    ...new Set(
      (runners.data ?? [])
        .filter(({ kind }) => kind === "local")
        .flatMap(({ capabilities }) => capabilities?.executors ?? []),
    ),
  ].sort();
  const defaultExecutor = executor ?? (choices.length === 1 ? choices[0] : undefined);
  const parsed = botFields.safeParse({
    name,
    rolePrompt,
    defaultExecutor,
    defaultProjectId: project?.id ?? null,
  });
  const create = useMutation({
    mutationFn: (input: RpcInput["bots"]["create"]) => client.rpc.bots.create(input),
    onSuccess: (bot) => {
      cache.setQueryData(client.queries.bot(workspaceId, bot.id).queryKey, bot);
      cache.setQueryData(client.queries.bots(workspaceId).queryKey, (list) => [
        ...(list ?? []),
        bot,
      ]);
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      done();
      router.push({ pathname: "/bots/[botId]", params: { botId: bot.id, workspaceId } });
    },
  });
  function submit() {
    if (submitting.current || !parsed.success || (projectId && !project)) return;
    submitting.current = true;
    create.mutate(
      { workspaceId, ...parsed.data },
      { onSettled: () => (submitting.current = false) },
    );
  }
  function chooseProject(id: string | null) {
    setProjectId(id);
    setProjectsOpen(false);
  }
  const pending = create.isPending;
  return (
    <>
      <Section title={t("bot.new")}>
        <Field
          label={t("bot.name")}
          value={name}
          onChangeText={setName}
          maxLength={200}
          editable={!pending}
        />
        <Field
          label={t("bot.instructions")}
          value={rolePrompt}
          onChangeText={setRolePrompt}
          maxLength={32_000}
          multiline
          editable={!pending}
        />
      </Section>
      <Section>
        <Row
          title={t("bot.defaultProject")}
          detail={project?.name ?? t("bot.noDefaultProject")}
          expanded={projectsOpen}
          disabled={pending}
          onPress={() => setProjectsOpen((open) => !open)}
        />
        {projectsOpen && (
          <>
            <Row
              title={t("bot.noDefaultProject")}
              selected={!projectId}
              disabled={pending}
              onPress={() => chooseProject(null)}
            />
            {projects.isPending ? (
              <Pending />
            ) : projects.isError ? (
              <LoadError retry={projects.refetch} />
            ) : (
              projects.data.map(({ id, name }) => (
                <Row
                  key={id}
                  title={name}
                  selected={projectId === id}
                  disabled={pending}
                  onPress={() => chooseProject(id)}
                />
              ))
            )}
          </>
        )}
        <Field
          label={t("command.executor")}
          value={defaultExecutor ?? ""}
          onChangeText={setExecutor}
          maxLength={80}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!pending}
        />
        {choices.length > 1 &&
          choices.map((choice) => (
            <Row
              key={choice}
              title={choice}
              selected={defaultExecutor === choice}
              disabled={pending}
              onPress={() => setExecutor(choice)}
            />
          ))}
        {runners.isSuccess && !choices.length && (
          <Body tone="muted">{t("bot.createExecutorHint")}</Body>
        )}
      </Section>
      <SettingsError error={create.error} />
      <Action
        label={t(pending ? "bot.creating" : "bot.create")}
        disabled={pending || !parsed.success || !!(projectId && !project)}
        onPress={submit}
      />
      <Action
        label={t("botSettings.cancel")}
        kind="secondary"
        disabled={pending}
        onPress={cancel}
      />
    </>
  );
}
