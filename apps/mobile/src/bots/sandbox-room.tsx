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
import { Action, Body, Field, Heading, Screen, Section, useCopy } from "../ui";

type Approval = RpcOutput["approvals"]["get"];
const scrolls = [
  ["computer.scrollUp", 0, -480],
  ["computer.scrollDown", 0, 480],
  ["computer.scrollLeft", -480, 0],
  ["computer.scrollRight", 480, 0],
] as const;

export default function SandboxRoom({
  approval,
  onClose,
}: {
  approval: Approval;
  onClose: () => void;
}) {
  const cache = useQueryClient();
  const { client } = useSession();
  const t = useCopy();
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
      ? "computer.closed"
      : room.issue
        ? (`computer.${room.issue}` as const)
        : room.lease
          ? "computer.controlling"
          : "computer.observeOnly";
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
            <Heading>{t("computer.room")}</Heading>
            <View accessibilityLiveRegion="polite">
              <Body>{t(status)}</Body>
            </View>
            {room.lease && (
              <Body tone="muted">
                {t("computer.until")} · {new Date(room.lease.expiresAt).toLocaleTimeString()}
              </Body>
            )}
            {room.lease ? (
              <>
                <Body tone="muted">{t("computer.leaveHint")}</Body>
                <Action
                  kind="secondary"
                  label={t("computer.renew")}
                  disabled={!room.canManageLease}
                  onPress={() => void room.renew()}
                />
                <Action
                  label={t("computer.release")}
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
                label={t("computer.acquire")}
                disabled={!room.canTakeover}
                onPress={() => void room.takeOver()}
              />
            )}
            {!!room.error && !room.issue && <Body tone="danger">{t("computer.inputError")}</Body>}
            <Action kind="secondary" label={t("computer.closeRoom")} onPress={onClose} />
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
                  accessibilityLabel={t("computer.screen")}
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
                {t(room.screenError ? "computer.screenError" : "computer.screenLoading")}
              </Body>
            </View>
          ) : null}
          <Section>
            <Field
              label={t("computer.remoteText")}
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
              label={t("computer.sendText")}
              disabled={!canControl || !text}
              onPress={() => {
                const input = text;
                setText("");
                void send({ type: "type", text: input });
              }}
            />
          </Section>
          <Section title={t("computer.keys")}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {sandboxKeys.map((key) => (
                <Action
                  key={key}
                  kind="secondary"
                  label={t(`computer.key.${key}`)}
                  disabled={!canControl}
                  onPress={() => void send({ type: "key", key })}
                />
              ))}
            </View>
          </Section>
          <Section title={t("computer.scroll")}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {scrolls.map(([label, deltaX, deltaY]) => (
                <Action
                  key={label}
                  kind="secondary"
                  label={t(label)}
                  disabled={!canControl}
                  onPress={() => void send({ type: "scroll", ...center, deltaX, deltaY })}
                />
              ))}
              <Action
                kind="secondary"
                label={t("computer.clickCenter")}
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
