import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import {
  Add01Icon,
  ArrowRight01Icon,
  BotIcon,
  PinIcon,
  PlayCircleIcon,
  Shield01Icon,
  TaskDone01Icon,
} from "@kipivo/icons";
import { keys, useProjectReviews, useRunners } from "@kipivo/client/react";
import type { RpcOutput } from "@kipivo/protocol";
import { FlashList } from "@shopify/flash-list";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { DevicePicker, useDeviceFilter, useDeviceName } from "../device-picker";
import { assignedDevice, matchesDevice } from "../devices";
import { RunStatus } from "../run-status";
import { useSession } from "../session";
import { useTheme } from "../theme";
import {
  Badge,
  EmptyState,
  GroupedRow,
  LoadError,
  NativeIcon,
  Pending,
  type GroupedPosition,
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
type ActiveRunSummary = Pick<Activity["runs"][number], "id" | "title" | "status">;
type ApprovalItem = {
  kind: "approval";
  approval: Activity["approvals"][number];
  botName?: string;
  title?: string;
};
type RunItem = {
  kind: "run";
  run: ActiveRunSummary;
  subtitle?: string;
  active?: boolean;
};
type BotItem = {
  kind: "bot";
  bot: Bot;
  projectName?: string;
  deviceName: string;
  activeRun?: ActiveRunSummary;
  hasPending: boolean;
};
type Row =
  | { kind: "heading"; section: "approvals" | "active" | "bots"; count: number; first: boolean }
  | (ApprovalItem & { position: GroupedPosition })
  | (RunItem & { position: GroupedPosition })
  | (BotItem & { position: GroupedPosition });

function positionFor(index: number, length: number): GroupedPosition {
  if (length === 1) return "single";
  if (index === 0) return "first";
  if (index === length - 1) return "last";
  return "middle";
}

function rowKey(row: Row) {
  switch (row.kind) {
    case "heading":
      return row.section;
    case "approval":
      return row.approval.id;
    case "run":
      return `${row.active ? "active" : "review"}:${row.run.id}`;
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
  const projects = useQuery(client.queries.projects(workspaceId));
  const activity = useQuery(client.queries.botActivity(workspaceId));
  const projectReviews = useProjectReviews(client, workspaceId);
  const runners = useRunners(client, workspaceId);
  const runById = new Map(activity.data?.runs.map((run) => [run.id, run]));
  const botById = new Map(bots.data?.map((bot) => [bot.id, bot]));
  const projectById = new Map(projects.data?.map((project) => [project.id, project.name]));
  const runnerById = new Map(runners.data?.map((runner) => [runner.id, runner]));
  const latestRunByBot = new Map<string, Activity["runs"][number]>();
  for (const run of activity.data?.runs ?? []) {
    if (!latestRunByBot.has(run.botId)) latestRunByBot.set(run.botId, run);
  }
  const allBotRuns = activity.data?.runs ?? [];
  const awaiting = allBotRuns.filter(({ status }) => status === "awaiting_review");
  const inProgress = allBotRuns.filter(({ status }) => status !== "awaiting_review");
  const runIds = [
    ...new Set([
      ...allBotRuns.map(({ id }) => id),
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
  const pendingBotIds = new Set(acquiredApprovals.flatMap(({ botId }) => (botId ? [botId] : [])));
  const approvalRuns = new Set(
    acquiredApprovals.filter(({ kind }) => kind === "merge_diff").map(({ runId }) => runId),
  );

  const approvalItems: (ApprovalItem | RunItem)[] = [];
  for (const approval of acquiredApprovals) {
    const device = approval.terminalRunnerId
      ? assignedDevice(runnerById, undefined, approval.terminalRunnerId)
      : deviceFor(approval.botId, approval.runId);
    if (!matchesDevice(filter, device)) continue;
    approvalItems.push({
      kind: "approval",
      approval,
      botName: approval.botId ? botById.get(approval.botId)?.name : undefined,
      title: approval.runId ? runById.get(approval.runId)?.title : undefined,
    });
  }
  for (const run of awaiting) {
    if (approvalRuns.has(run.id) || !matchesDevice(filter, deviceFor(run.botId, run.id))) continue;
    approvalItems.push({ kind: "run", run, subtitle: botById.get(run.botId)?.name });
  }
  for (const { run, task, projectName } of projectReviews.reviews) {
    if (run.botId || !matchesDevice(filter, assignedDevice(runnerById, undefined, run.runnerId)))
      continue;
    approvalItems.push({
      kind: "run",
      run: { id: run.id, title: task.title, status: run.status },
      subtitle: projectName,
    });
  }

  const activeItems: RunItem[] = [];
  for (const run of inProgress) {
    if (!matchesDevice(filter, deviceFor(run.botId, run.id))) continue;
    const bot = botById.get(run.botId);
    const projectName = bot?.defaultProjectId ? projectById.get(bot.defaultProjectId) : undefined;
    activeItems.push({
      kind: "run",
      run,
      active: true,
      subtitle: [bot?.name, projectName].filter(Boolean).join(" · ") || undefined,
    });
  }

  const sortedBots = [...(bots.data ?? [])].sort((first, second) => {
    const pinDiff = Number(!!second.pinnedAt) - Number(!!first.pinnedAt);
    if (pinDiff !== 0) return pinDiff;
    const workDiff =
      Number(pendingBotIds.has(second.id) || latestRunByBot.has(second.id)) -
      Number(pendingBotIds.has(first.id) || latestRunByBot.has(first.id));
    if (workDiff !== 0) return workDiff;
    return (latestRunByBot.get(second.id)?.id ?? "").localeCompare(
      latestRunByBot.get(first.id)?.id ?? "",
    );
  });
  const botItems: BotItem[] = sortedBots.flatMap((bot) => {
    const activeRun = latestRunByBot.get(bot.id);
    const device = deviceFor(bot.id, activeRun?.id);
    if (!matchesDevice(filter, device)) return [];
    return [
      {
        kind: "bot",
        bot,
        projectName: bot.defaultProjectId ? projectById.get(bot.defaultProjectId) : undefined,
        deviceName: deviceName(device),
        activeRun,
        hasPending: pendingBotIds.has(bot.id),
      },
    ];
  });

  const rows: Row[] = [];
  if (approvalItems.length) {
    rows.push(
      {
        kind: "heading",
        section: "approvals",
        count: approvalItems.length,
        first: rows.length === 0,
      },
      ...approvalItems.map((item, index) => ({
        ...item,
        position: positionFor(index, approvalItems.length),
      })),
    );
  }
  if (activeItems.length) {
    rows.push(
      { kind: "heading", section: "active", count: activeItems.length, first: rows.length === 0 },
      ...activeItems.map((item, index) => ({
        ...item,
        position: positionFor(index, activeItems.length),
      })),
    );
  }
  if (botItems.length) {
    rows.push(
      { kind: "heading", section: "bots", count: botItems.length, first: rows.length === 0 },
      ...botItems.map((item, index) => ({
        ...item,
        position: positionFor(index, botItems.length),
      })),
    );
  }

  const fetchingFilter =
    filter !== "all" && (runners.isPending || runDetails.some(({ isPending }) => isPending));
  const refresh = () => {
    void Promise.all([
      bots.refetch(),
      projects.refetch(),
      activity.refetch(),
      runners.refetch(),
      projectReviews.refresh(),
      ...runDetails.map((run) => run.refetch()),
    ]);
  };

  function renderRow(row: Row) {
    if (row.kind === "heading") {
      const label =
        row.section === "approvals"
          ? m.activityPendingApprovals
          : row.section === "active"
            ? m.activityActiveRuns
            : m.botConversations;
      return (
        <View style={[styles.headingRow, !row.first && styles.headingGap]}>
          <Text accessibilityRole="header" style={[styles.sectionTitle, { color: theme.muted }]}>
            {`${t(label)} (${row.count})`}
          </Text>
          {row.section === "bots" && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(m.botTitle)}
              hitSlop={8}
              onPress={() => router.push("/bots")}
              style={({ pressed }) => [styles.sectionAction, { opacity: pressed ? 0.65 : 1 }]}
            >
              <Text style={[styles.sectionActionText, { color: theme.accent }]}>
                {t(m.botTitle)}
              </Text>
              <NativeIcon icon={ArrowRight01Icon} size={16} />
            </Pressable>
          )}
        </View>
      );
    }
    if (row.kind === "approval") {
      const { approval, botName, title, position } = row;
      return (
        <GroupedRow
          position={position}
          title={title ?? t(approvalKindLabels[approval.kind])}
          detail={botName}
          detailLines={1}
          icon={Shield01Icon}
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
      );
    }
    if (row.kind === "run") {
      const { run, subtitle, active, position } = row;
      return (
        <GroupedRow
          position={position}
          title={run.title}
          detail={subtitle}
          detailLines={1}
          icon={active ? PlayCircleIcon : TaskDone01Icon}
          accessory={<RunStatus status={run.status} />}
          onPress={() =>
            router.push({ pathname: "/runs/[runId]", params: { runId: run.id, workspaceId } })
          }
        />
      );
    }
    const detail = [row.projectName, row.deviceName].filter(Boolean).join(" · ");
    return (
      <GroupedRow
        position={row.position}
        title={row.bot.name}
        detail={detail || undefined}
        detailLines={1}
        icon={row.bot.pinnedAt ? PinIcon : BotIcon}
        accessory={
          row.hasPending ? (
            <Badge label={t(m.approvalStatusPending)} tone="warning" />
          ) : row.activeRun ? (
            <RunStatus status={row.activeRun.status} />
          ) : undefined
        }
        onPress={() =>
          router.push({ pathname: "/bots/[botId]", params: { botId: row.bot.id, workspaceId } })
        }
      />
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
          <NativeIcon icon={Add01Icon} size={25} />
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
        onRefresh={refresh}
        refreshing={bots.isRefetching || activity.isRefetching || projectReviews.refreshing}
        ListHeaderComponent={
          bots.isError || activity.isError || projectReviews.error ? (
            <View style={styles.errorBanner}>
              <LoadError retry={refresh} />
            </View>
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

const styles = StyleSheet.create({
  dispatch: {
    height: 48,
    width: 48,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 24,
  },
  headingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingBottom: 7,
  },
  headingGap: {
    paddingTop: 18,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: "600",
  },
  sectionAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    minHeight: 32,
  },
  sectionActionText: {
    fontSize: 13,
    fontWeight: "600",
  },
  errorBanner: {
    paddingBottom: 12,
  },
});
