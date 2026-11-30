import { SnippetChoices } from "../snippet-choices";
import { useCreateRun, useCreateTask, useProjects, useRunners } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { availableExecutorProfiles, availableRunFlows, id, label, prompt } from "@kipivo/protocol";
import { useLocale } from "@kipivo/i18n";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { AttachmentPicker, useAttachments } from "../attachments";
import { AccountProfileChoices } from "../account-profile";
import { RunFlowChoices, useRunFlowPreference } from "../run-flow";
import { VoiceDraft } from "../voice-draft";
import { useSession } from "../session";
import {
  Action,
  Body,
  EmptyState,
  Field,
  GroupedCard,
  GroupedRow,
  LoadError,
  Pending,
  Screen,
  Section,
  useCopy,
} from "../ui";

export default function Dispatch() {
  const params = useLocalSearchParams();
  const projectId = id.safeParse(params.projectId);
  const taskId = id.safeParse(params.taskId);
  const valid = projectId.success && (params.taskId === undefined || taskId.success);
  return (
    <Screen adjustForKeyboard>
      {valid ? (
        <Form key={projectId.data} projectId={projectId.data} taskId={taskId.data} />
      ) : params.projectId === undefined && params.taskId === undefined ? (
        <ChooseProject />
      ) : (
        <LoadError />
      )}
    </Screen>
  );
}

function ChooseProject() {
  const { client, workspaceId } = useSession();
  const projects = useProjects(client, workspaceId);
  const router = useRouter();
  const t = useCopy();
  if (projects.isPending) return <Pending />;
  if (projects.isError) return <LoadError retry={projects.refetch} />;
  if (!projects.data.length) return <EmptyState title={t("mobile.emptyProjects")} />;
  return (
    <GroupedCard title={t("mobile.projects")}>
      {projects.data.map((project) => (
        <GroupedRow
          key={project.id}
          title={project.name}
          detail={project.defaultBranch}
          icon="folder-open"
          onPress={() => router.setParams({ projectId: project.id })}
        />
      ))}
    </GroupedCard>
  );
}

function Form({ projectId, taskId }: { projectId: string; taskId?: string }) {
  const { client, workspaceId } = useSession();
  const locale = useLocale();
  const t = useCopy();
  const router = useRouter();
  const runners = useRunners(client, workspaceId);
  const bindings = useQuery(client.queries.bindings(workspaceId, projectId));
  const createTask = useCreateTask(client, workspaceId);
  const createRun = useCreateRun(client, workspaceId);
  const [createdTaskId, setCreatedTaskId] = useState(taskId);
  const [title, setTitle] = useState("");
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [instructions, setInstructions] = useState("");
  const [profile, setProfile] = useState("");
  const [selection, setSelection] = useState<string>();
  const attachments = useAttachments();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const boundIds = new Set(bindings.data?.map((binding) => binding.runnerId));
  const capabilities = (runners.data ?? [])
    .filter((runner) => runner.online && runner.kind === "local" && boundIds.has(runner.id))
    .map((runner) => runner.capabilities);
  const executors = new Set(capabilities.flatMap((caps) => caps?.executors ?? []));
  const executor =
    selection && executors.has(selection) ? selection : executors.values().next().value;
  const profiles = availableExecutorProfiles(capabilities, executor ?? "");
  const modes = availableRunFlows(capabilities, executor ?? "");
  const flow = useRunFlowPreference(modes);
  const fieldsValid =
    !!createdTaskId || (label.safeParse(title).success && prompt.safeParse(instructions).success);
  const canDispatch = fieldsValid && !!executor && !attachments.busy && !voiceBusy;
  async function submit() {
    if (!executor || !canDispatch || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const nextTaskId =
        createdTaskId ??
        (
          await createTask.mutateAsync({
            projectId,
            title,
            prompt: instructions,
            fileIds: attachments.files.map((file) => file.id),
          })
        ).id;
      setCreatedTaskId(nextTaskId);
      const run = await createRun.mutateAsync({
        taskId: nextTaskId,
        executor,
        profile: profiles.includes(profile) ? profile : undefined,
        ...(flow.value !== "run" && { flowMode: flow.value }),
      });
      router.replace({ pathname: "/runs/[runId]", params: { runId: run.id, taskId: nextTaskId } });
    } catch (failure) {
      setError(actionErrorMessage(failure, locale));
    } finally {
      setBusy(false);
    }
  }
  if (runners.isPending || bindings.isPending) return <Pending />;
  if (runners.isError || bindings.isError)
    return (
      <LoadError
        retry={() => {
          void runners.refetch();
          void bindings.refetch();
        }}
      />
    );
  return (
    <>
      {!taskId && (
        <Section>
          <Field
            label={t("mobile.title")}
            value={title}
            onChangeText={setTitle}
            editable={!busy && !createdTaskId}
          />
          <Field
            label={t("command.prompt")}
            value={instructions}
            onChangeText={setInstructions}
            editable={!busy && !createdTaskId}
            multiline
          />
          <SnippetChoices value={instructions} choose={setInstructions} />
          <VoiceDraft
            onBusy={setVoiceBusy}
            disabled={busy || !!createdTaskId}
            onText={(text) =>
              setInstructions((current) =>
                [current.trimEnd(), text].filter(Boolean).join("\n").slice(0, 32_000),
              )
            }
          />
          <AttachmentPicker selection={attachments} disabled={busy || !!createdTaskId} />
        </Section>
      )}
      <Section title={t("command.executor")}>
        {!executors.size && <Body tone="muted">{t("command.noExecutors")}</Body>}
        {[...executors.keys()].map((name) => (
          <Action
            key={name}
            label={name}
            kind={executor === name ? "primary" : "secondary"}
            disabled={busy}
            onPress={() => {
              setSelection(name);
              setProfile("");
            }}
          />
        ))}
      </Section>
      <AccountProfileChoices
        profiles={profiles}
        value={profile}
        onChange={setProfile}
        disabled={busy}
      />
      <RunFlowChoices modes={modes} {...flow} disabled={busy} />
      {error && <Body tone="danger">{error}</Body>}
      <Action
        label={t(busy ? "command.dispatching" : taskId ? "mobile.startRun" : "command.dispatch")}
        disabled={!canDispatch || busy}
        onPress={() => void submit()}
      />
    </>
  );
}
