import { actionErrorMessage } from "@kipivo/i18n/errors";
import { prompt } from "@kipivo/protocol";
import { useLocale } from "@kipivo/i18n";
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { AttachmentList, AttachmentPicker, useAttachments } from "../attachments";
import { useTheme } from "../theme";
import { Action, Body, useCopy } from "../ui";

export type OutboxMessage = {
  id: number;
  content: string;
  dispatch: boolean;
  fileIds: string[];
  error?: { cause: unknown };
};

export function BotComposer({
  botName,
  canDispatch,
  cloud,
  send,
}: {
  botName: string;
  canDispatch: boolean;
  cloud: boolean;
  send: (content: string, dispatch: boolean, fileIds: string[]) => void;
}) {
  const t = useCopy();
  const theme = useTheme();
  const [draft, setDraft] = useState("");
  const attachments = useAttachments();
  const disabled = !draft.trim() || attachments.busy;
  const dispatchLabel = cloud ? "bot.sendAndAllowCloudRun" : "bot.sendAndRun";

  function submit(dispatch: boolean) {
    const result = prompt.safeParse(draft);
    if (!result.success || disabled) return;
    setDraft("");
    send(
      result.data,
      dispatch,
      attachments.files.map((file) => file.id),
    );
    attachments.clear();
  }

  return (
    <View style={[styles.composer, { backgroundColor: theme.panel, borderColor: theme.line }]}>
      <View style={styles.inner}>
        <TextInput
          accessibilityLabel={t("bot.messageTo", { name: botName })}
          placeholder={t("bot.messageToPlaceholder", { name: botName })}
          placeholderTextColor={theme.muted}
          selectionColor={theme.accent}
          multiline
          textAlignVertical="top"
          maxLength={32_000}
          value={draft}
          onChangeText={setDraft}
          style={[styles.input, { color: theme.ink }]}
        />
        <AttachmentPicker selection={attachments} />
        <View style={styles.actions}>
          {canDispatch && (
            <Action
              label={t("bot.send")}
              kind="secondary"
              disabled={disabled}
              onPress={() => submit(false)}
            />
          )}
          <Action
            label={t(canDispatch ? dispatchLabel : "bot.send")}
            disabled={disabled}
            onPress={() => submit(canDispatch)}
          />
        </View>
        {cloud && (
          <Body tone="muted">{t(canDispatch ? "bot.cloudRunHint" : "bot.cloudNeedsProject")}</Body>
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
  const t = useCopy();
  const locale = useLocale();
  return (
    <View style={styles.outbox}>
      <Body>{message.content}</Body>
      <AttachmentList ids={message.fileIds} />
      {message.error ? (
        <>
          <View accessibilityLiveRegion="polite">
            <Body tone="danger">{t("bot.sendFailed")}</Body>
            <Body tone="muted">{actionErrorMessage(message.error.cause, locale)}</Body>
          </View>
          <View style={styles.actions}>
            <Action kind="secondary" label={t("mobile.dismiss")} onPress={dismiss} />
            <Action kind="secondary" label={t("mobile.retry")} onPress={retry} />
          </View>
        </>
      ) : (
        <Body tone="muted">{t("bot.sending")}</Body>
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
