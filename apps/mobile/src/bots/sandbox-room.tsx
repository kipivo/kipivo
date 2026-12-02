import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import {
  framePosition,
  keys,
  sandboxFrameUri,
  sandboxKeys,
  useSandboxRoom,
} from "@kipivo/client/react";
import type { RpcOutput } from "@kipivo/protocol";
import { uuid } from "expo";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AppState, Image, Modal, Pressable, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useSession } from "../session";
import { useTheme } from "../theme";
import { Action, Body, Field, Heading, Screen, Section } from "../ui";

type Approval = RpcOutput["approvals"]["get"];
const scrolls = [
  ["scrollUp", m.computerScrollUp, 0, -480],
  ["scrollDown", m.computerScrollDown, 0, 480],
  ["scrollLeft", m.computerScrollLeft, -480, 0],
  ["scrollRight", m.computerScrollRight, 480, 0],
] as const;
const issueLabels = {
  conflict: m.computerConflict,
  expired: m.computerExpired,
  closed: m.computerClosed,
};
const keyLabels = {
  Enter: m.computerKeyEnter,
  Tab: m.computerKeyTab,
  Escape: m.computerKeyEscape,
  Backspace: m.computerKeyBackspace,
  Delete: m.computerKeyDelete,
  ArrowUp: m.computerKeyArrowUp,
  ArrowDown: m.computerKeyArrowDown,
  ArrowLeft: m.computerKeyArrowLeft,
  ArrowRight: m.computerKeyArrowRight,
  Space: m.computerKeySpace,
};

export default function SandboxRoom({
  approval,
  onClose,
}: {
  approval: Approval;
  onClose: () => void;
}) {
  const cache = useQueryClient();
  const { client } = useSession();
  const { t } = useLocale();
  const theme = useTheme();
  const [foreground, setForeground] = useState(AppState.currentState === "active");
  const [text, setText] = useState("");
  const [size, setSize] = useState<{ width: number; height: number }>();
  const room = useSandboxRoom({
    rpc: client.rpc,
    approvalId: approval.id,
    approvalExpiresAt: approval.expiresAt,
    active: approval.status === "pending" && foreground,
    makeLeaseId: uuid.v4,
  });
  const { frame, canControl, send } = room;
  const leaseId = room.lease?.leaseId;
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setForeground(state === "active");
      if (state !== "active") setText("");
    });
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (!leaseId) setText("");
  }, [leaseId]);

  const status =
    approval.status !== "pending"
      ? m.computerClosed
      : room.issue
        ? issueLabels[room.issue]
        : room.lease
          ? m.computerControlling
          : m.computerObserveOnly;
  const center = frame
    ? { x: Math.floor(frame.width / 2), y: Math.floor(frame.height / 2) }
    : { x: 0, y: 0 };

  return (
    <Modal visible onRequestClose={onClose} animationType="none" presentationStyle="fullScreen">
      <SafeAreaView
        edges={["top"]}
        style={{ flex: 1, backgroundColor: theme.canvas }}
        accessibilityViewIsModal
      >
        <Screen adjustForKeyboard>
          <Section>
            <Heading>{t(m.computerRoom)}</Heading>
            <View accessibilityLiveRegion="polite">
              <Body>{t(status)}</Body>
            </View>
            {room.lease && (
              <Body tone="muted">
                {t(m.computerUntil)} · {new Date(room.lease.expiresAt).toLocaleTimeString()}
              </Body>
            )}
            {room.lease ? (
              <>
                <Body tone="muted">{t(m.computerLeaveHint)}</Body>
                <Action
                  kind="secondary"
                  label={t(m.computerRenew)}
                  disabled={!room.canManageLease}
                  onPress={() => void room.renew()}
                />
                <Action
                  label={t(m.computerRelease)}
                  disabled={!room.canManageLease}
                  onPress={() =>
                    void room.release().then((ok) => {
                      if (!ok) return;
                      onClose();
                      void cache.invalidateQueries({
                        queryKey: keys.workspace(approval.workspaceId),
                      });
                    })
                  }
                />
              </>
            ) : (
              <Action
                label={t(m.computerAcquire)}
                disabled={!room.canTakeover}
                onPress={() => void room.takeOver()}
              />
            )}
            {!!room.error && !room.issue && <Body tone="danger">{t(m.computerInputError)}</Body>}
            <Action kind="secondary" label={t(m.computerCloseRoom)} onPress={onClose} />
          </Section>
          {frame ? (
            <Pressable
              accessible={false}
              disabled={!canControl}
              onLayout={(event) => {
                const { width, height } = event.nativeEvent.layout;
                setSize({ width, height });
              }}
              onPress={(event) => {
                if (!size?.width || !size.height || !canControl) return;
                const { locationX, locationY } = event.nativeEvent;
                void send({
                  type: "click",
                  ...framePosition(frame, locationX, locationY, size.width, size.height),
                });
              }}
              style={{
                backgroundColor: theme.panel,
                borderColor: theme.line,
                borderWidth: 1,
                borderRadius: 8,
                overflow: "hidden",
              }}
            >
              <View pointerEvents="none">
                <Image
                  accessibilityLabel={t(m.computerScreen)}
                  accessible
                  source={{ uri: sandboxFrameUri(frame) }}
                  resizeMode="stretch"
                  style={{ width: "100%", aspectRatio: frame.width / frame.height }}
                />
              </View>
            </Pressable>
          ) : approval.status === "pending" && !room.issue ? (
            <View accessibilityLiveRegion="polite">
              <Body tone="muted">
                {t(room.screenError ? m.computerScreenError : m.computerScreenLoading)}
              </Body>
            </View>
          ) : null}
          <Section>
            <Field
              label={t(m.computerRemoteText)}
              secureTextEntry
              autoComplete="off"
              autoCorrect={false}
              autoCapitalize="none"
              maxLength={2000}
              editable={canControl}
              value={text}
              onChangeText={setText}
            />
            <Action
              label={t(m.computerSendText)}
              disabled={!canControl || !text}
              onPress={() => {
                const input = text;
                setText("");
                void send({ type: "type", text: input });
              }}
            />
          </Section>
          <Section title={t(m.computerKeys)}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {sandboxKeys.map((key) => (
                <Action
                  key={key}
                  kind="secondary"
                  label={t(keyLabels[key])}
                  disabled={!canControl}
                  onPress={() => void send({ type: "key", key })}
                />
              ))}
            </View>
          </Section>
          <Section title={t(m.computerScroll)}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {scrolls.map(([key, label, deltaX, deltaY]) => (
                <Action
                  key={key}
                  kind="secondary"
                  label={t(label)}
                  disabled={!canControl}
                  onPress={() => void send({ type: "scroll", ...center, deltaX, deltaY })}
                />
              ))}
              <Action
                kind="secondary"
                label={t(m.computerClickCenter)}
                disabled={!canControl}
                onPress={() => void send({ type: "click", ...center })}
              />
            </View>
          </Section>
        </Screen>
      </SafeAreaView>
    </Modal>
  );
}
