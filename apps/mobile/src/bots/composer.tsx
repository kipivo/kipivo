import * as m from "@kipivo/i18n/messages";
import { SnippetChoices } from "../snippet-choices";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import {
  availableExecutorProfiles,
  availableRunFlows,
  executorName,
  modelName,
  prompt,
  type RunFlowMode,
} from "@kipivo/protocol";
import { useLocale } from "@kipivo/i18n";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { AttachmentList, AttachmentPicker, useAttachments } from "../attachments";
import { AccountProfileChoices } from "../account-profile";
import { RunFlowChoices, useRunFlowPreference } from "../run-flow";
import { useSession } from "../session";
import { useTheme } from "../theme";
import { VoiceDraft } from "../voice-draft";
import { Action, Body, Field } from "../ui";

export type OutboxMessage = {
  id: number;
  content: string;
  dispatch: boolean;
  fileIds: string[];
  executor?: string;
  model?: string;
  profile?: string;
  flowMode?: RunFlowMode;
  error?: { cause: unknown };
};

export function BotComposer({
  botName,
  canDispatch,
  projectId,
  preferredRunnerId,
  sandbox,
  defaultExecutor,
  defaultModel,
  cloud,
  send,
}: {
  botName: string;
  canDispatch: boolean;
  projectId: string | null;
  preferredRunnerId: string | null;
  sandbox: boolean;
  defaultExecutor: string;
  defaultModel: string | null;
  cloud: boolean;
  send: (message: Omit<OutboxMessage, "id" | "error">) => void;
}) {
  const { t } = useLocale();
  const { client, workspaceId } = useSession();
  const theme = useTheme();
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [profile, setProfile] = useState("");
  const [executor, setExecutor] = useState("");
  const [model, setModel] = useState("");
  const bindings = useQuery({
    ...client.queries.bindings(workspaceId, projectId ?? workspaceId),
    enabled: !!projectId && !cloud,
  });
  const runners = useQuery({
    ...client.queries.runners(workspaceId),
    enabled: !!projectId && !cloud,
  });
  const bound = new Set(bindings.data?.map(({ runnerId }) => runnerId));
  const caps = (runners.data ?? [])
    .filter(
      (runner) =>
        runner.online &&
        bound.has(runner.id) &&
        runner.kind === (sandbox ? "sandbox" : "local") &&
        (!preferredRunnerId || runner.id === preferredRunnerId),
    )
    .map((runner) => runner.capabilities);
  const runtime = executor.trim() || defaultExecutor;
  const profiles = availableExecutorProfiles(caps, runtime);
  const modes = availableRunFlows(caps, runtime);
  const flow = useRunFlowPreference(modes);
  const attachments = useAttachments();
  const disabled = !draft.trim() || attachments.busy || voiceBusy;
  const dispatchLabel = cloud ? m.botSendAndAllowCloudRun : m.botSendAndRun;

  function submit(dispatch: boolean) {
    const result = prompt.safeParse(draft);
    if (!result.success || disabled) return;
    setDraft("");
    send({
      content: result.data,
      dispatch,
      fileIds: attachments.files.map((file) => file.id),
      ...(dispatch && {
        executor: executorName.safeParse(executor).data,
        model: modelName.safeParse(model).data,
        profile: !cloud && profiles.includes(profile) ? profile : undefined,
        ...(!cloud && flow.value !== "run" && { flowMode: flow.value }),
      }),
    });
    attachments.clear();
    setOverrideOpen(false);
    setExecutor("");
    setProfile("");
    setModel("");
  }

  return (
    <View style={[styles.composer, { backgroundColor: theme.panel, borderColor: theme.line }]}>
      <View style={styles.inner}>
        <TextInput
          accessibilityLabel={t(m.botMessageTo, { name: botName })}
          placeholder={t(m.botMessageToPlaceholder, { name: botName })}
          placeholderTextColor={theme.muted}
          selectionColor={theme.accent}
          multiline
          textAlignVertical="top"
          maxLength={32_000}
          value={draft}
          onChangeText={setDraft}
          style={[styles.input, { color: theme.ink }]}
        />
        <SnippetChoices value={draft} choose={setDraft} />
        <VoiceDraft
          onBusy={setVoiceBusy}
          onText={(text) =>
            setDraft((current) =>
              [current.trimEnd(), text].filter(Boolean).join("\n").slice(0, 32_000),
            )
          }
        />
        <AttachmentPicker selection={attachments} />
        {canDispatch && (
          <Action
            label={t(m.botTurnRuntime)}
            kind="secondary"
            onPress={() => setOverrideOpen(!overrideOpen)}
          />
        )}
        {canDispatch && overrideOpen && (
          <>
            <Field
              label={t(m.commandExecutor)}
              placeholder={defaultExecutor}
              maxLength={80}
              value={executor}
              onChangeText={(value) => {
                setExecutor(value);
                setProfile("");
              }}
            />
            <Field
              label={t(m.commandModel)}
              placeholder={defaultModel ?? t(m.commandDefaultModel)}
              maxLength={200}
              value={model}
              onChangeText={setModel}
            />
          </>
        )}
        {canDispatch && !cloud && (
          <>
            <AccountProfileChoices profiles={profiles} value={profile} onChange={setProfile} />
            <RunFlowChoices modes={modes} {...flow} />
          </>
        )}
        <View style={styles.actions}>
          {canDispatch && (
            <Action
              label={t(m.botSend)}
              kind="secondary"
              disabled={disabled}
              onPress={() => submit(false)}
            />
          )}
          <Action
            label={t(canDispatch ? dispatchLabel : m.botSend)}
            disabled={disabled}
            onPress={() => submit(canDispatch)}
          />
        </View>
        {cloud && (
          <Body tone="muted">{t(canDispatch ? m.botCloudRunHint : m.botCloudNeedsProject)}</Body>
        )}
      </View>
    </View>
  );
}

export function OutboxRow({
  message,
  retry,
  dismiss,
}: {
  message: OutboxMessage;
  retry: () => void;
  dismiss: () => void;
}) {
  const { locale, t } = useLocale();
  return (
    <View style={styles.outbox}>
      <Body>{message.content}</Body>
      {(message.executor || message.model) && (
        <Body tone="muted">{[message.executor, message.model].filter(Boolean).join(" · ")}</Body>
      )}
      <AttachmentList ids={message.fileIds} />
      {message.error ? (
        <>
          <View accessibilityLiveRegion="polite">
            <Body tone="danger">{t(m.botSendFailed)}</Body>
            <Body tone="muted">{actionErrorMessage(message.error.cause, locale)}</Body>
          </View>
          <View style={styles.actions}>
            <Action kind="secondary" label={t(m.mobileDismiss)} onPress={dismiss} />
            <Action kind="secondary" label={t(m.mobileRetry)} onPress={retry} />
          </View>
        </>
      ) : (
        <Body tone="muted">{t(m.botSending)}</Body>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  composer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingVertical: 8 },
  inner: { maxWidth: 720, alignSelf: "center", width: "100%", gap: 6 },
  input: { minHeight: 48, maxHeight: 136, padding: 8, fontSize: 16 },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 },
  outbox: { gap: 5, paddingHorizontal: 4 },
});
