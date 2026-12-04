import * as m from "@kipivo/i18n/messages";
import { Clock01Icon, TaskDone01Icon } from "@kipivo/icons";
import { useLocale } from "@kipivo/i18n";
import { useRunners, useWorkspaceRoutines } from "@kipivo/client/react";
import type { RpcOutput } from "@kipivo/protocol";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Switch, View } from "react-native";
import { SettingsError, useSettingsMutation } from "../bots/settings/controls";
import { DevicePicker, useDeviceFilter } from "../device-picker";
import { assignedDevice, matchesDevice } from "../devices";
import { useSession } from "../session";
import { useTheme } from "../theme";
import { EmptyState, GroupedCard, GroupedRow, LoadError, Pending, SegmentedControl } from "../ui";
import { TabPage } from "./page";

type Routine = RpcOutput["routines"]["listWorkspace"]["routines"][number];

export function RoutinesScreen() {
  const [segment, setSegment] = useState(0);
  const { client, workspaceId } = useSession();
  const router = useRouter();
  const { locale, t } = useLocale();
  const theme = useTheme();
  const filter = useDeviceFilter();
  const feed = useWorkspaceRoutines(client, workspaceId);
  const runners = useRunners(client, workspaceId);
  const bots = useQuery(client.queries.bots(workspaceId));
  const cache = useSettingsMutation(
    workspaceId,
    ({ routineId, enabled }: { routineId: string; enabled: boolean }) =>
      client.rpc.routines.update({ routineId, enabled }),
  );
  const botById = new Map(bots.data?.map((bot) => [bot.id, bot]));
  const runnerById = new Map(runners.data?.map((runner) => [runner.id, runner]));
  const matches = (botId: string, runId?: string | null) =>
    matchesDevice(filter, assignedDevice(runnerById, botById.get(botId), runId));
  const groups = new Map<string, Routine[]>();
  for (const routine of feed.data?.routines ?? []) {
    if (!matches(routine.botId)) continue;
    const group = groups.get(routine.botId);
    if (group) group.push(routine);
    else groups.set(routine.botId, [routine]);
  }
  const reports =
    feed.data?.reports.filter(({ botId, runnerId }) => matches(botId, runnerId)) ?? [];
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const filterPending = filter !== "all" && (bots.isPending || runners.isPending);
  const filterError = filter !== "all" && (bots.isError || runners.isError);

  return (
    <TabPage title={t(m.mobileRoutines)} leading={<DevicePicker />} scroll>
      <SegmentedControl
        values={[t(m.mobileTasks), t(m.mobileRoutineResults)]}
        label={t(m.mobileRoutines)}
        selectedIndex={segment}
        onSelect={setSegment}
      />
      {feed.isPending || filterPending ? (
        <Pending />
      ) : feed.isError || filterError ? (
        <LoadError
          retry={() => void Promise.all([feed.refetch(), runners.refetch(), bots.refetch()])}
        />
      ) : segment === 0 ? (
        groups.size > 0 ? (
          Array.from(groups, ([botId, routines]) => (
            <GroupedCard title={routines[0]?.botName} key={botId}>
              {routines.map((routine) => (
                <View key={routine.id}>
                  <GroupedRow
                    title={routine.name}
                    detail={`${routine.cron} · ${routine.timezone}`}
                    icon={Clock01Icon}
                    accessory={
                      <Switch
                        accessibilityLabel={routine.name}
                        accessibilityHint={t(routine.enabled ? m.routinePause : m.routineEnable)}
                        hitSlop={8}
                        trackColor={{ true: theme.accent, false: theme.line }}
                        value={routine.enabled}
                        disabled={cache.isPending}
                        onValueChange={(enabled) =>
                          cache.mutate({ routineId: routine.id, enabled })
                        }
                      />
                    }
                  />
                  {cache.variables?.routineId === routine.id && cache.isError && (
                    <View style={{ padding: 12 }}>
                      <SettingsError error={cache.error} />
                    </View>
                  )}
                </View>
              ))}
            </GroupedCard>
          ))
        ) : (
          <EmptyState title={t(m.routineEmpty)} />
        )
      ) : reports.length > 0 ? (
        <GroupedCard>
          {reports.map((report) => (
            <GroupedRow
              key={report.id}
              icon={TaskDone01Icon}
              title={report.botName}
              detail={`${dates.format(new Date(report.createdAt))}\n${report.summary}`}
              onPress={() => {
                if (report.runId)
                  router.push({
                    pathname: "/runs/[runId]",
                    params: { runId: report.runId, workspaceId },
                  });
                else
                  router.push({
                    pathname: "/bots/[botId]",
                    params: { botId: report.botId, workspaceId },
                  });
              }}
            />
          ))}
        </GroupedCard>
      ) : (
        <EmptyState title={t(m.mobileEmptyRoutineResults)} />
      )}
    </TabPage>
  );
}
