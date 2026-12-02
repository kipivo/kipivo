import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys, useProjects, useRunners } from "@kipivo/client/react";
import { botFields, type RpcInput } from "@kipivo/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { useSession } from "../session";
import { Action, Body, Field, LoadError, Pending, Row, Section } from "../ui";
import { localRunnerChoices, preferredRunnerForDraft } from "./create-runner";
import { SettingsError } from "./settings/controls";

export function CreateBot({ cancel, done }: { cancel: () => void; done: () => void }) {
  const { client, workspaceId } = useSession();
  const router = useRouter();
  const cache = useQueryClient();
  const { t } = useLocale();
  const projects = useProjects(client, workspaceId);
  const runners = useRunners(client, workspaceId);
  const runtime = useQuery({
    queryKey: [...keys.workspace(workspaceId), "bot-runtime-options"],
    queryFn: ({ signal }) => client.rpc.bots.runtimeOptions({ workspaceId }, { signal }),
  });
  const cloudEnabled = runtime.data?.cloudEnabled === true;
  const [name, setName] = useState("");
  const [rolePrompt, setRolePrompt] = useState("");
  const [executor, setExecutor] = useState<string>();
  const [runtimeMode, setRuntimeMode] = useState<"runner_executor" | "cloud_pi">("runner_executor");
  const activeRuntimeMode = cloudEnabled ? runtimeMode : "runner_executor";
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [runnersOpen, setRunnersOpen] = useState(false);
  const [runnerSelection, setRunnerSelection] = useState<string | null>();
  const submitting = useRef(false);
  const project = projects.data?.find(({ id }) => id === projectId);
  const localRunners = localRunnerChoices(runners.data ?? []);
  const preferredRunnerId = preferredRunnerForDraft(localRunners, runnerSelection);
  const preferredRunner = localRunners.find(({ id }) => id === preferredRunnerId);
  const runnerUnavailable = !!preferredRunnerId && !preferredRunner;
  const choices = [
    ...new Set(
      (preferredRunner ? [preferredRunner] : localRunners).flatMap(
        ({ capabilities }) => capabilities?.executors ?? [],
      ),
    ),
  ].sort();
  const defaultExecutor = executor ?? (choices.length === 1 ? choices[0] : undefined);
  const parsed = botFields.safeParse({
    name,
    rolePrompt,
    defaultExecutor,
    preferredRunnerId,
    defaultProjectId: project?.id ?? null,
    runtimeMode: activeRuntimeMode,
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
    if (submitting.current || !parsed.success || (projectId && !project) || runnerUnavailable)
      return;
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
  function chooseRunner(id: string | null) {
    setRunnerSelection(id);
    setRunnersOpen(false);
  }
  const pending = create.isPending;
  return (
    <>
      <Section title={t(m.botNew)}>
        <Field
          label={t(m.botName)}
          value={name}
          onChangeText={setName}
          maxLength={200}
          editable={!pending}
        />
        <Field
          label={t(m.botInstructions)}
          value={rolePrompt}
          onChangeText={setRolePrompt}
          maxLength={32_000}
          multiline
          editable={!pending}
        />
      </Section>
      <Section>
        {cloudEnabled && (
          <>
            <Row
              title={t(m.botRuntimeLocal)}
              detail={t(m.botRuntimeLocalHint)}
              selected={activeRuntimeMode === "runner_executor"}
              disabled={pending}
              onPress={() => setRuntimeMode("runner_executor")}
            />
            <Row
              title={t(m.botRuntimeCloud)}
              detail={t(m.botRuntimeCloudHint)}
              selected={activeRuntimeMode === "cloud_pi"}
              disabled={pending}
              onPress={() => setRuntimeMode("cloud_pi")}
            />
          </>
        )}
        <Row
          title={t(m.botDefaultProject)}
          detail={project?.name ?? t(m.botNoDefaultProject)}
          expanded={projectsOpen}
          disabled={pending}
          onPress={() => setProjectsOpen((open) => !open)}
        />
        {activeRuntimeMode === "runner_executor" && !projectId && (
          <Body tone="muted">{t(m.botLocalNeedsProject)}</Body>
        )}
        {projectsOpen && (
          <>
            <Row
              title={t(m.botNoDefaultProject)}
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
        <Row
          title={t(m.botRuntimePreferredRunner)}
          detail={
            preferredRunner?.name ??
            t(runnerUnavailable ? m.botRuntimeRunnerUnavailable : m.botRuntimeAutomaticRunner)
          }
          expanded={runnersOpen}
          disabled={pending}
          onPress={() => setRunnersOpen((open) => !open)}
        />
        {runnersOpen && (
          <>
            <Row
              title={t(m.botRuntimeAutomaticRunner)}
              selected={!preferredRunnerId}
              disabled={pending}
              onPress={() => chooseRunner(null)}
            />
            {runners.isPending ? (
              <Pending />
            ) : runners.isError ? (
              <LoadError retry={runners.refetch} />
            ) : (
              localRunners.map(({ id, name, online }) => (
                <Row
                  key={id}
                  title={name}
                  detail={t(online ? m.mobileOnline : m.mobileOffline)}
                  selected={preferredRunnerId === id}
                  disabled={pending}
                  onPress={() => chooseRunner(id)}
                />
              ))
            )}
          </>
        )}
        <Field
          label={t(m.commandExecutor)}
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
          <Body tone="muted">{t(m.botCreateExecutorHint)}</Body>
        )}
      </Section>
      <SettingsError error={create.error} />
      <Action
        label={t(pending ? m.botCreating : m.botCreate)}
        disabled={pending || !parsed.success || !!(projectId && !project) || runnerUnavailable}
        onPress={submit}
      />
      <Action label={t(m.botSettingsCancel)} kind="secondary" disabled={pending} onPress={cancel} />
    </>
  );
}
