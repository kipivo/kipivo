import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Add01Icon, BotIcon, Cancel01Icon, PinIcon, Search01Icon } from "@kipivo/icons";
import { MobileIcon } from "../icons";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { RunStatus } from "../run-status";
import { useSession } from "../session";
import { useTheme } from "../theme";
import { Badge, EmptyState, GroupedCard, GroupedRow, LoadError, Pending, Screen } from "../ui";
import { CreateBot } from "./create";
import { groupMobileBots, type MobileBot } from "./messages";

export function BotsScreen() {
  const { client, workspaceId } = useSession();
  const bots = useQuery(client.queries.bots(workspaceId));
  const projects = useQuery(client.queries.projects(workspaceId));
  const activity = useQuery(client.queries.botActivity(workspaceId));
  const router = useRouter();
  const { t } = useLocale();
  const theme = useTheme();
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const [now] = useState(Date.now);

  if (creating) {
    const close = () => setCreating(false);
    return (
      <Screen adjustForKeyboard>
        <CreateBot cancel={close} done={close} />
      </Screen>
    );
  }

  const projectNames = new Map(projects.data?.map(({ id, name }) => [id, name]));
  const activeRunByBot = new Map(activity.data?.runs.map((run) => [run.botId, run]));
  const { groups, pending } = groupMobileBots(
    bots.data ?? [],
    projectNames,
    activity.data,
    search,
    now,
  );
  const sections: { key: string; title: string; items: MobileBot[] }[] = [
    {
      key: "working",
      title: `${t(m.botWorking)} (${groups.working.length})`,
      items: groups.working,
    },
    {
      key: "settled",
      title: `${t(m.botSettled)} (${groups.settled.length})`,
      items: groups.settled,
    },
    {
      key: "snoozed",
      title: `${t(m.botSnoozed)} (${groups.snoozed.length})`,
      items: groups.snoozed,
    },
  ];
  const hasAny = sections.some(({ items }) => items.length > 0);

  return (
    <Screen>
      <View style={styles.toolbar}>
        <View style={[styles.searchBox, { backgroundColor: theme.panel, borderColor: theme.line }]}>
          <MobileIcon icon={Search01Icon} size={17} color={theme.muted} />
          <TextInput
            accessibilityLabel={t(m.botSearch)}
            placeholder={t(m.botSearch)}
            placeholderTextColor={theme.muted}
            value={search}
            onChangeText={setSearch}
            returnKeyType="search"
            style={[styles.searchInput, { color: theme.ink }]}
          />
          {search.length > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(m.mobileClose)}
              onPress={() => setSearch("")}
              style={styles.clearButton}
            >
              <MobileIcon icon={Cancel01Icon} size={15} color={theme.muted} />
            </Pressable>
          )}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(m.botNew)}
          onPress={() => setCreating(true)}
          style={({ pressed }) => [
            styles.newButton,
            { backgroundColor: theme.primary, opacity: pressed ? 0.72 : 1 },
          ]}
        >
          <MobileIcon icon={Add01Icon} size={21} color={theme.onPrimary} />
        </Pressable>
      </View>

      {bots.isPending ? (
        <Pending />
      ) : bots.isError ? (
        <LoadError retry={bots.refetch} />
      ) : !hasAny ? (
        <EmptyState
          title={t(search.trim() ? m.botNoMatches : m.botTitle)}
          detail={search.trim() ? undefined : t(m.botCreateHint)}
        />
      ) : (
        sections.map(
          ({ key, title, items }) =>
            items.length > 0 && (
              <GroupedCard key={key} title={title}>
                {items.map((bot, index) => {
                  const project = projectNames.get(bot.defaultProjectId ?? "");
                  const runtime =
                    bot.runtimeMode === "cloud_pi"
                      ? t(m.botRuntimeCloud)
                      : [bot.defaultExecutor, bot.defaultModel].filter(Boolean).join(" · ");
                  const detail = [project, runtime].filter(Boolean).join(" · ");
                  const run = activeRunByBot.get(bot.id);
                  const hasPending = pending.has(bot.id);
                  return (
                    <GroupedRow
                      key={bot.id}
                      icon={bot.pinnedAt ? PinIcon : BotIcon}
                      title={bot.name}
                      detail={detail || undefined}
                      detailLines={1}
                      last={index === items.length - 1}
                      accessory={
                        hasPending ? (
                          <Badge label={t(m.approvalStatusPending)} tone="warning" />
                        ) : run ? (
                          <RunStatus status={run.status} />
                        ) : undefined
                      }
                      onPress={() =>
                        router.push({
                          pathname: "/bots/[botId]",
                          params: { botId: bot.id, workspaceId },
                        })
                      }
                    />
                  );
                })}
              </GroupedCard>
            ),
        )
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  toolbar: { flexDirection: "row", alignItems: "center", gap: 8 },
  searchBox: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
  },
  searchInput: { flex: 1, fontSize: 15, paddingVertical: 8 },
  clearButton: {
    minWidth: 32,
    minHeight: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  newButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
});
