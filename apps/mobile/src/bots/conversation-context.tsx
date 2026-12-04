import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useRouter } from "expo-router";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { RunStatus } from "../run-status";
import { useSession } from "../session";
import { useTheme } from "../theme";
import type { MobileActivity } from "./messages";

export function ConversationContext({
  projectName,
  runtimeLabel,
  activeRun,
}: {
  projectName?: string;
  runtimeLabel: string;
  activeRun?: MobileActivity["runs"][number];
}) {
  const { workspaceId } = useSession();
  const router = useRouter();
  const theme = useTheme();
  return (
    <View style={[styles.contextStrip, { borderBottomColor: theme.line }]}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.contextStripContent}
      >
        {projectName && (
          <View
            style={[styles.contextPill, { backgroundColor: theme.panel, borderColor: theme.line }]}
          >
            <MaterialIcons name="folder-open" size={14} color={theme.muted} accessible={false} />
            <Text numberOfLines={1} style={[styles.contextText, { color: theme.ink }]}>
              {projectName}
            </Text>
          </View>
        )}
        {runtimeLabel ? (
          <View
            style={[styles.contextPill, { backgroundColor: theme.panel, borderColor: theme.line }]}
          >
            <MaterialIcons name="terminal" size={14} color={theme.muted} accessible={false} />
            <Text numberOfLines={1} style={[styles.contextText, { color: theme.muted }]}>
              {runtimeLabel}
            </Text>
          </View>
        ) : null}
        {activeRun && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={activeRun.title}
            onPress={() =>
              router.push({
                pathname: "/runs/[runId]",
                params: { runId: activeRun.id, workspaceId },
              })
            }
            style={({ pressed }) => [
              styles.contextPill,
              {
                backgroundColor: theme.panel,
                borderColor: theme.line,
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <RunStatus status={activeRun.status} />
            <MaterialIcons name="chevron-right" size={15} color={theme.muted} accessible={false} />
          </Pressable>
        )}
      </ScrollView>
    </View>
  );
}

export function ConversationLiveWork({
  count,
  stopping,
  onStop,
}: {
  count: number;
  stopping: boolean;
  onStop?: () => void;
}) {
  const { t } = useLocale();
  const theme = useTheme();
  return (
    <View style={[styles.liveBar, { borderTopColor: theme.line, backgroundColor: theme.canvas }]}>
      <View style={styles.liveLabel}>
        <View style={[styles.liveDot, { backgroundColor: theme.info }]} />
        <Text style={[styles.liveText, { color: theme.muted }]}>{t(m.botLiveWork, { count })}</Text>
      </View>
      {onStop && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(m.botStop)}
          disabled={stopping}
          onPress={onStop}
          style={({ pressed }) => [
            styles.stopButton,
            { borderColor: theme.line, opacity: pressed || stopping ? 0.6 : 1 },
          ]}
        >
          <MaterialIcons name="stop" size={14} color={theme.ink} accessible={false} />
          <Text style={[styles.stopText, { color: theme.ink }]}>{t(m.botStop)}</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  contextStrip: { borderBottomWidth: StyleSheet.hairlineWidth },
  contextStripContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  contextPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    maxWidth: 200,
    minHeight: 32,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  contextText: { fontSize: 12, fontWeight: "500", flexShrink: 1 },
  liveBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 6,
    maxWidth: 744,
    width: "100%",
    alignSelf: "center",
  },
  liveLabel: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1 },
  liveDot: { width: 8, height: 8, borderRadius: 4 },
  liveText: { fontSize: 13, fontWeight: "500" },
  stopButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 36,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
  },
  stopText: { fontSize: 13, fontWeight: "600" },
});
