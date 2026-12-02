import * as m from "@kipivo/i18n/messages";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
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
import { useState, type ComponentRef, type RefObject } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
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
  draft: controlledDraft,
  onDraftChange,
  inputRef,
  onOpenSettings,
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
  draft?: string;
  onDraftChange?: (value: string) => void;
  inputRef?: RefObject<ComponentRef<typeof TextInput> | null>;
  onOpenSettings?: () => void;
  send: (message: Omit<OutboxMessage, "id" | "error">) => void;
}) {
  const { t } = useLocale();
  const { client, workspaceId } = useSession();
  const theme = useTheme();
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [uncontrolledDraft, setUncontrolledDraft] = useState("");
  const draft = controlledDraft ?? uncontrolledDraft;
  const setDraft = (next: string | ((current: string) => string)) => {
    const value = typeof next === "function" ? next(draft) : next;
    if (onDraftChange) onDraftChange(value);
    else setUncontrolledDraft(value);
  };
  const [dispatch, setDispatch] = useState(canDispatch);
  const [prevCanDispatch, setPrevCanDispatch] = useState(canDispatch);
  if (canDispatch !== prevCanDispatch) {
    setPrevCanDispatch(canDispatch);
    setDispatch(canDispatch);
  }
  const [drawer, setDrawer] = useState<"attachments" | "runtime" | null>(null);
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
  const willDispatch = canDispatch && dispatch;
  const dispatchLabel = cloud ? m.botAllowCloudRun : m.botStartRun;
  const flowLabels: Record<RunFlowMode, typeof m.runFlowRun> = {
    run: m.runFlowRun,
    analyze_then_do: m.runFlowAnalyzeThenDo,
    wait_for_go: m.runFlowWaitForGo,
  };
  const runtimeSummary = [
    !cloud && modes.length > 1 ? t(flowLabels[flow.value]) : undefined,
    model.trim() || defaultModel || runtime,
    !cloud && profiles.includes(profile) ? profile : undefined,
  ]
    .filter(Boolean)
    .join(" · ");

  function submit() {
    const result = prompt.safeParse(draft);
    if (!result.success || disabled) return;
    setDraft("");
    send({
      content: result.data,
      dispatch: willDispatch,
      fileIds: attachments.files.map((file) => file.id),
      ...(willDispatch && {
        executor: executorName.safeParse(executor).data,
        model: modelName.safeParse(model).data,
        profile: !cloud && profiles.includes(profile) ? profile : undefined,
        ...(!cloud && flow.value !== "run" && { flowMode: flow.value }),
      }),
    });
    attachments.clear();
    setDrawer(null);
    setExecutor("");
    setProfile("");
    setModel("");
  }

  return (
    <View style={styles.outer}>
      <View style={[styles.card, { backgroundColor: theme.panel, borderColor: theme.line }]}>
        {drawer === "attachments" && (
          <View style={[styles.drawer, { borderBottomColor: theme.line }]}>
            <AttachmentPicker selection={attachments} />
          </View>
        )}
        {drawer === "runtime" && willDispatch && (
          <View style={[styles.drawer, { borderBottomColor: theme.line }]}>
            {!cloud && (
              <>
                <RunFlowChoices modes={modes} {...flow} />
                <AccountProfileChoices profiles={profiles} value={profile} onChange={setProfile} />
              </>
            )}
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
          </View>
        )}
        {drawer !== "attachments" &&
          (attachments.files.length > 0 || attachments.busy || attachments.error) && (
            <View style={styles.chips}>
              {attachments.files.map((file) => (
                <Pressable
                  key={file.id}
                  accessibilityRole="button"
                  accessibilityLabel={t(m.attachmentRemove, { name: file.filename })}
                  onPress={() => attachments.remove(file.id)}
                  style={[styles.chip, { backgroundColor: theme.sunken, borderColor: theme.line }]}
                >
                  <Text numberOfLines={1} style={[styles.chipText, { color: theme.ink }]}>
                    {file.filename}
                  </Text>
                  <MaterialIcons name="close" size={14} color={theme.muted} accessible={false} />
                </Pressable>
              ))}
              {attachments.busy && <Body tone="muted">{t(m.attachmentUploading)}</Body>}
              {attachments.error && <Body tone="danger">{attachments.error}</Body>}
            </View>
          )}
        <TextInput
          ref={inputRef}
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
        <View style={styles.toolbar}>
          <View style={styles.controls}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(m.attachmentChoose)}
              accessibilityState={{ expanded: drawer === "attachments" }}
              onPress={() =>
                setDrawer((current) => (current === "attachments" ? null : "attachments"))
              }
              style={({ pressed }) => [
                styles.iconButton,
                {
                  backgroundColor:
                    drawer === "attachments" || attachments.files.length > 0
                      ? theme.sunken
                      : "transparent",
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <MaterialIcons
                name="attach-file"
                size={20}
                color={attachments.files.length > 0 ? theme.accent : theme.muted}
                accessible={false}
              />
              {attachments.files.length > 0 && (
                <Text style={[styles.count, { color: theme.accent }]}>
                  {attachments.files.length}
                </Text>
              )}
            </Pressable>
            {canDispatch && (
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel={t(dispatchLabel)}
                accessibilityState={{ checked: dispatch }}
                onPress={() => {
                  const next = !dispatch;
                  setDispatch(next);
                  if (!next && drawer === "runtime") setDrawer(null);
                }}
                style={({ pressed }) => [
                  styles.pill,
                  {
                    backgroundColor: dispatch ? theme.badge.accent : theme.sunken,
                    borderColor: dispatch ? theme.accent : theme.line,
                    opacity: pressed ? 0.7 : 1,
                  },
                ]}
              >
                <MaterialIcons
                  name={dispatch ? "bolt" : "chat-bubble-outline"}
                  size={15}
                  color={dispatch ? theme.accent : theme.muted}
                  accessible={false}
                />
                <Text
                  numberOfLines={1}
                  style={[styles.pillText, { color: dispatch ? theme.accent : theme.muted }]}
                >
                  {t(dispatchLabel)}
                </Text>
              </Pressable>
            )}
            {willDispatch && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t(m.botTurnRuntime)}
                accessibilityState={{ expanded: drawer === "runtime" }}
                onPress={() => setDrawer((current) => (current === "runtime" ? null : "runtime"))}
                style={({ pressed }) => [
                  styles.pill,
                  {
                    backgroundColor: drawer === "runtime" ? theme.sunken : "transparent",
                    borderColor: theme.line,
                    opacity: pressed ? 0.7 : 1,
                  },
                ]}
              >
                <MaterialIcons name="tune" size={15} color={theme.muted} accessible={false} />
                <Text numberOfLines={1} style={[styles.pillText, { color: theme.muted }]}>
                  {runtimeSummary}
                </Text>
              </Pressable>
            )}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(
              willDispatch ? (cloud ? m.botSendAndAllowCloudRun : m.botSendAndRun) : m.botSend,
            )}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={submit}
            style={({ pressed }) => [
              styles.sendButton,
              {
                backgroundColor: disabled ? theme.sunken : theme.primary,
                opacity: pressed ? 0.75 : 1,
              },
            ]}
          >
            <MaterialIcons
              name="arrow-upward"
              size={20}
              color={disabled ? theme.muted : theme.onPrimary}
              accessible={false}
            />
          </Pressable>
        </View>
        {!canDispatch && (
          <View style={styles.hintRow}>
            <Body tone="muted">{t(cloud ? m.botCloudNeedsProject : m.botLocalNeedsProject)}</Body>
            {!cloud && onOpenSettings && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t(m.botSettingsTitle)}
                hitSlop={10}
                onPress={onOpenSettings}
                style={({ pressed }) => [styles.hintLinkButton, { opacity: pressed ? 0.65 : 1 }]}
              >
                <Text style={[styles.hintLink, { color: theme.accent }]}>
                  {t(m.botSettingsTitle)}
                </Text>
              </Pressable>
            )}
          </View>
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
  const theme = useTheme();
  return (
    <View style={[styles.outbox, { backgroundColor: theme.badge.accent, borderColor: theme.line }]}>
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
          <View style={styles.outboxActions}>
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
  outer: {
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 8,
    maxWidth: 744,
    width: "100%",
    alignSelf: "center",
  },
  card: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 8,
    gap: 6,
  },
  drawer: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: 10,
    gap: 8,
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    maxWidth: 180,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  chipText: { fontSize: 12, fontWeight: "500", flexShrink: 1 },
  input: { minHeight: 40, maxHeight: 132, paddingHorizontal: 4, paddingVertical: 6, fontSize: 16 },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  controls: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  iconButton: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 999,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
    gap: 2,
  },
  count: { fontSize: 12, fontWeight: "700" },
  pill: {
    minHeight: 44,
    maxWidth: 168,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 12,
  },
  pillText: { fontSize: 13, fontWeight: "600", flexShrink: 1 },
  sendButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  outbox: {
    alignSelf: "flex-end",
    maxWidth: "88%",
    borderRadius: 16,
    borderBottomRightRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 5,
  },
  outboxActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 },
  hintRow: { gap: 4, paddingHorizontal: 4, paddingTop: 2 },
  hintLinkButton: { alignSelf: "flex-start", paddingVertical: 4 },
  hintLink: { fontSize: 13, fontWeight: "600" },
});
