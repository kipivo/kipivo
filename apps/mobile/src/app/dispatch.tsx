import * as m from "@kipivo/i18n/messages";
import { Folder01Icon } from "@kipivo/icons";
import { SnippetChoices } from "../snippet-choices";
import { useCreateRun, useCreateTask, useProjects, useRunners } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { availableExecutorProfiles, availableRunFlows, id, label, prompt } from "@kipivo/protocol";
import { useLocale } from "@kipivo/i18n";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Image } from "react-native";
import { useConnectionAvailable, useOfflineDraft } from "../offline-store";
import { readSharedDraft, type SharedDraft } from "../share-draft";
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
} from "../ui";

export default function Dispatch() {
  const params = useLocalSearchParams();
  const { workspaceId } = useSession();
  const { t } = useLocale();
  const [shared, setShared] = useState<{ token: string; draft?: SharedDraft }>();
  const share = typeof params.share === "string" ? params.share : undefined;
  useEffect(() => {
    if (!share) return;
    let active = true;
    let received: SharedDraft | undefined;
    void readSharedDraft().then(
      (draft) => {
        received = draft;
        if (active) setShared({ token: share, draft });
        else if (draft.image?.file.exists) draft.image.file.delete();
      },
      () => active && setShared({ token: share }),
    );
    return () => {
      active = false;
      if (received?.image?.file.exists) received.image.file.delete();
    };
  }, [share]);
  if (share && shared?.token !== share)
    return (
      <Screen>
        <Pending />
      </Screen>
    );
  const projectId = id.safeParse(params.projectId);
  const taskId = id.safeParse(params.taskId);
  const valid = projectId.success && (params.taskId === undefined || taskId.success);
  return (
    <Screen adjustForKeyboard>
      {share && !shared?.draft && <Body tone="danger">{t(m.offlineShareFailed)}</Body>}
      {valid ? (
        <Form
          key={`${workspaceId}:${projectId.data}:${params.taskId ?? ""}:${share ?? ""}`}
          projectId={projectId.data}
          taskId={taskId.data}
          shared={shared?.draft}
        />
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
  const { t } = useLocale();
  if (projects.isPending) return <Pending />;
  if (projects.isError) return <LoadError retry={projects.refetch} />;
  if (!projects.data.length) return <EmptyState title={t(m.mobileEmptyProjects)} />;
  return (
    <GroupedCard title={t(m.mobileProjects)}>
      {projects.data.map((project) => (
        <GroupedRow
          key={project.id}
          title={project.name}
          detail={project.defaultBranch ?? t(m.projectKindDirectory)}
          icon={Folder01Icon}
          onPress={() => router.setParams({ projectId: project.id })}
        />
      ))}
    </GroupedCard>
  );
}

function Form({
  projectId,
  taskId,
  shared,
}: {
  projectId: string;
  taskId?: string;
  shared?: SharedDraft;
}) {
  const { client, workspaceId } = useSession();
  const { locale, t } = useLocale();
  const router = useRouter();
  const runners = useRunners(client, workspaceId);
  const bindings = useQuery(client.queries.bindings(workspaceId, projectId));
  const createTask = useCreateTask(client, workspaceId);
  const createRun = useCreateRun(client, workspaceId);
  const online = useConnectionAvailable();
  const offline = useOfflineDraft("dispatch:" + projectId + ":" + (taskId ?? "new"));
  const [image, setImage] = useState(taskId ? undefined : shared?.image);
  const [createdTaskId, setCreatedTaskId] = useState(taskId ?? offline.draft.taskId);
  const [title, setTitle] = useState(offline.draft.title);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [instructions, setInstructions] = useState(() =>
    [offline.draft.text, shared?.text].filter(Boolean).join("\n").slice(0, 32_000),
  );
  function saveTitle(title: string) {
    setTitle(title);
    offline.save({ title, text: instructions });
  }
  function saveText(text: string) {
    setInstructions(text);
    offline.save({ title, text });
  }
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
  const canDispatch = online && fieldsValid && !!executor && !attachments.busy && !voiceBusy;
  async function submit() {
    if (!executor || !canDispatch || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const sharedFile =
        !createdTaskId && image
          ? await client.files.upload(workspaceId, image.file.name, image.mime, image.file)
          : undefined;
      const nextTaskId =
        createdTaskId ??
        (
          await createTask.mutateAsync({
            projectId,
            title,
            prompt: instructions,
            fileIds: [
              ...attachments.files.map((file) => file.id),
              ...(sharedFile ? [sharedFile.id] : []),
            ],
          })
        ).id;
      setCreatedTaskId(nextTaskId);
      const submitted = { title, text: instructions, taskId: nextTaskId };
      offline.save(submitted);
      const run = await createRun.mutateAsync({
        taskId: nextTaskId,
        executor,
        profile: profiles.includes(profile) ? profile : undefined,
        ...(flow.value !== "run" && { flowMode: flow.value }),
      });
      offline.clear(submitted);
      router.replace({ pathname: "/runs/[runId]", params: { runId: run.id, taskId: nextTaskId } });
    } catch (failure) {
      setError(actionErrorMessage(failure, locale));
    } finally {
      setBusy(false);
    }
  }
  if (taskId && online && (runners.isPending || bindings.isPending)) return <Pending />;
  if (taskId && online && (runners.isError || bindings.isError))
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
            label={t(m.mobileTitle)}
            value={title}
            onChangeText={saveTitle}
            editable={!busy && !createdTaskId}
          />
          <Field
            label={t(m.commandPrompt)}
            value={instructions}
            onChangeText={saveText}
            editable={!busy && !createdTaskId}
            multiline
          />
          {online && <SnippetChoices value={instructions} choose={saveText} />}
          {online && (
            <VoiceDraft
              onBusy={setVoiceBusy}
              disabled={busy || !!createdTaskId}
              onText={(text) =>
                saveText([instructions.trimEnd(), text].filter(Boolean).join("\n").slice(0, 32_000))
              }
            />
          )}
          {image && (
            <>
              <Image
                source={{ uri: image.file.uri }}
                accessibilityLabel={t(m.offlineSharedImage)}
                resizeMode="contain"
                style={{ height: 100, width: "100%" }}
              />
              <Action
                kind="secondary"
                label={t(m.offlineRemoveImage)}
                disabled={busy || !!createdTaskId}
                onPress={() => setImage(undefined)}
              />
            </>
          )}
          {online && (
            <AttachmentPicker selection={attachments} disabled={busy || !!createdTaskId} />
          )}
        </Section>
      )}
      {!online && <Body tone="muted">{t(m.offlineDraft)}</Body>}
      {online && offline.persisted && <Body tone="muted">{t(m.offlineReady)}</Body>}
      {offline.failed && <Body tone="danger">{t(m.offlineSaveFailed)}</Body>}
      {!online && !taskId && (
        <Action
          label={t(m.offlineSaveDraft)}
          disabled={busy || !(title || instructions)}
          onPress={() => offline.save({ title, text: instructions })}
        />
      )}
      {online && (runners.isError || bindings.isError) && (
        <LoadError
          retry={() => {
            void runners.refetch();
            void bindings.refetch();
          }}
        />
      )}
      <Section title={t(m.commandExecutor)}>
        {!executors.size && <Body tone="muted">{t(m.commandNoExecutors)}</Body>}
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
        label={t(busy ? m.commandDispatching : taskId ? m.mobileStartRun : m.commandDispatch)}
        disabled={!canDispatch || busy}
        onPress={() => void submit()}
      />
    </>
  );
}
