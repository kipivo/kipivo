import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import {
  ArrowUp02Icon,
  Attachment01Icon,
  BubbleChatIcon,
  FlashIcon,
  SlidersHorizontalIcon,
} from "@kipivo/icons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileIcon } from "../icons";
import { useTheme } from "../theme";
import { Body } from "../ui";

export function ComposerControls({
  attachmentCount,
  attachmentsOpen,
  canDispatch,
  cloud,
  disabled,
  dispatch,
  runtimeOpen,
  runtimeSummary,
  onToggleAttachments,
  onToggleDispatch,
  onToggleRuntime,
  onSubmit,
  onOpenSettings,
}: {
  attachmentCount: number;
  attachmentsOpen: boolean;
  canDispatch: boolean;
  cloud: boolean;
  disabled: boolean;
  dispatch: boolean;
  runtimeOpen: boolean;
  runtimeSummary: string;
  onToggleAttachments: () => void;
  onToggleDispatch: () => void;
  onToggleRuntime: () => void;
  onSubmit: () => void;
  onOpenSettings?: () => void;
}) {
  const { t } = useLocale();
  const theme = useTheme();
  const willDispatch = canDispatch && dispatch;
  const dispatchLabel = cloud ? m.botAllowCloudRun : m.botStartRun;
  return (
    <>
      <View style={styles.toolbar}>
        <View style={styles.controls}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(m.attachmentChoose)}
            accessibilityState={{ expanded: attachmentsOpen }}
            onPress={onToggleAttachments}
            style={({ pressed }) => [
              styles.iconButton,
              {
                backgroundColor:
                  attachmentsOpen || attachmentCount > 0 ? theme.sunken : "transparent",
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <MobileIcon
              icon={Attachment01Icon}
              size={19}
              color={attachmentCount > 0 ? theme.accent : theme.muted}
            />
            {attachmentCount > 0 && (
              <Text style={[styles.count, { color: theme.accent }]}>{attachmentCount}</Text>
            )}
          </Pressable>
          {canDispatch && (
            <Pressable
              accessibilityRole="switch"
              accessibilityLabel={t(dispatchLabel)}
              accessibilityState={{ checked: dispatch }}
              onPress={onToggleDispatch}
              style={({ pressed }) => [
                styles.pill,
                {
                  backgroundColor: dispatch ? theme.badge.accent : theme.sunken,
                  borderColor: dispatch ? theme.accent : theme.line,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <MobileIcon
                icon={dispatch ? FlashIcon : BubbleChatIcon}
                size={15}
                color={dispatch ? theme.accent : theme.muted}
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
              accessibilityState={{ expanded: runtimeOpen }}
              onPress={onToggleRuntime}
              style={({ pressed }) => [
                styles.pill,
                {
                  backgroundColor: runtimeOpen ? theme.sunken : "transparent",
                  borderColor: theme.line,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <MobileIcon icon={SlidersHorizontalIcon} size={15} color={theme.muted} />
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
          onPress={onSubmit}
          style={({ pressed }) => [
            styles.sendButton,
            {
              backgroundColor: disabled ? theme.sunken : theme.primary,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <MobileIcon
            icon={ArrowUp02Icon}
            size={19}
            color={disabled ? theme.muted : theme.onPrimary}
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
    </>
  );
}

const styles = StyleSheet.create({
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
  hintRow: { gap: 4, paddingHorizontal: 4, paddingTop: 2 },
  hintLinkButton: { alignSelf: "flex-start", paddingVertical: 4 },
  hintLink: { fontSize: 13, fontWeight: "600" },
});
