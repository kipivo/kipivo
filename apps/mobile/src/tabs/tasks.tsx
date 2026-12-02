import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys, useProjectReviews, useRunners } from "@kipivo/client/react";
import type { RpcOutput } from "@kipivo/protocol";
import { FlashList } from "@shopify/flash-list";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { DevicePicker, useDeviceFilter, useDeviceName } from "../device-picker";
import { assignedDevice, matchesDevice } from "../devices";
import { RunStatus } from "../run-status";
import { useSession } from "../session";
import { useTheme } from "../theme";
import {
  Badge,
  EmptyState,
  GroupedCard,
  GroupedRow,
  Heading,
  LoadError,
  NativeIcon,
  Pending,
} from "../ui";
import { TabPage, tabColumn, tabPadding } from "./page";

const approvalKindLabels = {
  merge_diff: m.approvalKindMergeDiff,
  shell_command: m.approvalKindShellCommand,
  external_action: m.approvalKindExternalAction,
  human_takeover: m.approvalKindHumanTakeover,
  agent_question: m.approvalKindAgentQuestion,
  plan_review: m.approvalKindPlanReview,
};

type Activity = RpcOutput["bots"]["activity"];
type Bot = RpcOutput["bots"]["list"][number];
type Row =
  | { kind: "heading"; section: "approvals" | "bots" }
  | { kind: "approval"; approval: Activity["approvals"][number]; botName?: string; title?: string }
  | {
      kind: "run";
      run: Pick<Activity["runs"][number], "id" | "title" | "status">;
      subtitle?: string;
    }
  | { kind: "bot"; bot: Bot; deviceName: string };

function rowKey(row: Row) {
  switch (row.kind) {
    case "heading":
      return row.section;
    case "approval":
      return row.approval.id;
    case "run":
      return row.run.id;
    case "bot":
      return row.bot.id;
  }
}

export function TasksScreen() {
  const { client, workspaceId } = useSession();
  const router = useRouter();
  const { t } = useLocale();
  const theme = useTheme();
  const filter = useDeviceFilter();
  const deviceName = useDeviceName();
  const bots = useQuery(client.queries.bots(workspaceId));
  const activity = useQuery(client.queries.botActivity(workspaceId));
  const projectReviews = useProjectReviews(client, workspaceId);
  const runners = useRunners(client, workspaceId);
  const runById = new Map(activity.data?.runs.map((run) => [run.id, run]));
  const botById = new Map(bots.data?.map((bot) => [bot.id, bot]));
  const runnerById = new Map(runners.data?.map((runner) => [runner.id, runner]));
  const latestByBot = new Map<string, string>();
  for (const run of activity.data?.runs ?? []) {
    if (!latestByBot.has(run.botId)) latestByBot.set(run.botId, run.id);
  }
  const awaiting = activity.data?.runs.filter(({ status }) => status === "awaiting_review") ?? [];
  const runIds = [
    ...new Set([
      ...latestByBot.values(),
      ...awaiting.map(({ id }) => id),
      ...(activity.data?.approvals.flatMap(({ runId }) => (runId ? [runId] : [])) ?? []),
    ]),
  ];
  // Runner assignment may change as a queued run is dispatched. Refresh with workspace activity.
  const runDetails = useQueries({
    queries: runIds.map((runId) => ({
      queryKey: [...keys.botActivity(workspaceId), "run", runId] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => client.rpc.runs.get({ runId }, { signal }),
    })),
  });
  const runnerForRun = new Map(runIds.map((id, index) => [id, runDetails[index]?.data?.runnerId]));
  const deviceFor = (botId: string | null, runId?: string | null) =>
    assignedDevice(
      runnerById,
      botId ? botById.get(botId) : undefined,
      runId ? runnerForRun.get(runId) : undefined,
    );
  const acquiredApprovals = activity.data?.approvals ?? [];
  const approvalRuns = new Set(
    acquiredApprovals.filter(({ kind }) => kind === "merge_diff").map(({ runId }) => runId),
  );
  const rows: Row[] = [];
  const approvals: Row[] = [];
  for (const approval of acquiredApprovals) {
    const device = approval.terminalRunnerId
      ? assignedDevice(runnerById, undefined, approval.terminalRunnerId)
      : deviceFor(approval.botId, approval.runId);
    if (!matchesDevice(filter, device)) continue;
    approvals.push({
      kind: "approval",
      approval,
      botName: approval.botId ? botById.get(approval.botId)?.name : undefined,
      title: approval.runId ? runById.get(approval.runId)?.title : undefined,
    });
  }
  for (const run of awaiting) {
    if (approvalRuns.has(run.id) || !matchesDevice(filter, deviceFor(run.botId, run.id))) continue;
    approvals.push({ kind: "run", run, subtitle: botById.get(run.botId)?.name });
  }
  for (const { run, task, projectName } of projectReviews.reviews) {
    if (run.botId || !matchesDevice(filter, assignedDevice(runnerById, undefined, run.runnerId)))
      continue;
    approvals.push({
      kind: "run",
      run: { id: run.id, title: task.title, status: run.status },
      subtitle: projectName,
    });
  }
  if (approvals.length) rows.push({ kind: "heading", section: "approvals" }, ...approvals);
  const activeBots = [...(bots.data ?? [])].sort((first, second) =>
    (latestByBot.get(second.id) ?? "").localeCompare(latestByBot.get(first.id) ?? ""),
  );
  const visibleBots = activeBots.flatMap((bot): Row[] => {
    const device = deviceFor(bot.id, latestByBot.get(bot.id));
    return matchesDevice(filter, device)
      ? [{ kind: "bot", bot, deviceName: deviceName(device) }]
      : [];
  });
  if (visibleBots.length) rows.push({ kind: "heading", section: "bots" }, ...visibleBots);

  const fetchingFilter =
    filter !== "all" && (runners.isPending || runDetails.some(({ isPending }) => isPending));
  const refresh = () => {
    void Promise.all([
      bots.refetch(),
      activity.refetch(),
      runners.refetch(),
      projectReviews.refresh(),
      ...runDetails.map((run) => run.refetch()),
    ]);
  };

  function renderRow(row: Row) {
    if (row.kind === "heading") {
      return (
        <View style={styles.heading}>
          <Heading>
            {t(row.section === "approvals" ? m.activityPendingApprovals : m.botConversations)}
          </Heading>
        </View>
      );
    }
    if (row.kind === "approval") {
      const { approval, botName, title } = row;
      return (
        <GroupedCard>
          <GroupedRow
            title={title ?? t(approvalKindLabels[approval.kind])}
            detail={botName}
            icon="rule"
            accessory={<Badge label={t(m.approvalStatusPending)} tone="warning" />}
            onPress={() =>
              router.push(
                approval.botId
                  ? {
                      pathname: "/bots/[botId]",
                      params: { botId: approval.botId, approvalId: approval.id, workspaceId },
                    }
                  : {
                      pathname: "/approvals/[approvalId]",
                      params: { approvalId: approval.id, workspaceId },
                    },
              )
            }
          />
        </GroupedCard>
      );
    }
    if (row.kind === "run") {
      const { run, subtitle } = row;
      return (
        <GroupedCard>
          <GroupedRow
            title={run.title}
            detail={subtitle}
            icon="fact-check"
            accessory={<RunStatus status={run.status} />}
            onPress={() =>
              router.push({ pathname: "/runs/[runId]", params: { runId: run.id, workspaceId } })
            }
          />
        </GroupedCard>
      );
    }
    return (
      <GroupedCard>
        <GroupedRow
          title={row.bot.name}
          detail={row.deviceName}
          icon="chat-bubble-outline"
          onPress={() =>
            router.push({ pathname: "/bots/[botId]", params: { botId: row.bot.id, workspaceId } })
          }
        />
      </GroupedCard>
    );
  }

  return (
    <TabPage
      title={t(m.mobileTasks)}
      leading={<DevicePicker />}
      trailing={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(m.mobileDispatch)}
          onPress={() => router.push("/dispatch")}
          style={({ pressed }) => [
            styles.dispatch,
            { backgroundColor: theme.panel, borderColor: theme.line, opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <NativeIcon name="add" size={25} />
        </Pressable>
      }
    >
      <FlashList
        data={rows}
        keyExtractor={rowKey}
        getItemType={(row) => row.kind}
        renderItem={({ item }) => renderRow(item)}
        style={tabColumn}
        contentContainerStyle={tabPadding}
        ItemSeparatorComponent={RowSpacing}
        onRefresh={refresh}
        refreshing={bots.isRefetching || activity.isRefetching || projectReviews.refreshing}
        ListHeaderComponent={
          bots.isError || activity.isError || projectReviews.error ? (
            <LoadError retry={refresh} />
          ) : null
        }
        ListEmptyComponent={
          bots.isPending || activity.isPending || projectReviews.pending || fetchingFilter ? (
            <Pending />
          ) : bots.isError || activity.isError || projectReviews.error ? null : (
            <EmptyState
              title={t(filter === "all" ? m.botEmpty : m.mobileNoFilteredConversations)}
            />
          )
        }
      />
    </TabPage>
  );
}

const RowSpacing = () => <View style={{ height: 8 }} />;

const styles = StyleSheet.create({
  dispatch: {
    height: 48,
    width: 48,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 24,
  },
  heading: { paddingTop: 8 },
});
