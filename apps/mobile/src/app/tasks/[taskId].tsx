import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { CommandLineIcon } from "@kipivo/icons";
import { useRuns } from "@kipivo/client/react";
import { useQuery } from "@tanstack/react-query";
import { useCachedEvidence, useConnectionAvailable } from "../../offline-store";
import { id } from "@kipivo/protocol";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";
import { RunStatus } from "../../run-status";
import { useSession } from "../../session";
import {
  Action,
  Body,
  EmptyState,
  GroupedCard,
  GroupedRow,
  LoadError,
  Pending,
  Screen,
  Section,
} from "../../ui";

export default function Task() {
  const params = useLocalSearchParams();
  const taskId = id.safeParse(params.taskId);
  const projectId = id.safeParse(params.projectId);
  return (
    <Screen>
      {taskId.success ? <Runs taskId={taskId.data} projectId={projectId.data} /> : <LoadError />}
    </Screen>
  );
}

function Runs({ taskId, projectId }: { taskId: string; projectId?: string }) {
  const { client, workspaceId } = useSession();
  const runs = useRuns(client, workspaceId, taskId);
  const tasks = useQuery({
    ...client.queries.tasks(workspaceId, projectId ?? taskId),
    enabled: Boolean(projectId),
  });
  const { t } = useLocale();
  const router = useRouter();
  const online = useConnectionAvailable();
  const cachedTasks = useCachedEvidence(
    "task",
    projectId ?? taskId,
    projectId ? tasks.data : undefined,
    !online,
  );
  const task = projectId ? cachedTasks?.find((item) => item.id === taskId) : undefined;
  const recorded = useCachedEvidence("task", taskId, runs.data, !online);

  if (!recorded && runs.isPending && online) return <Pending />;
  if (!recorded) return <LoadError retry={runs.refetch} />;

  return (
    <Section>
      <Stack.Screen options={{ title: task?.title ?? t(m.runTaskTitle) }} />
      {task && task.prompt !== task.title && (
        <GroupedCard title={task.title}>
          <View style={styles.promptBox}>
            <Body tone="muted">{task.prompt}</Body>
          </View>
        </GroupedCard>
      )}
      {projectId && (
        <Action
          label={t(m.mobileStartRun)}
          onPress={() => router.push({ pathname: "/dispatch", params: { projectId, taskId } })}
        />
      )}
      {!recorded.length ? (
        <EmptyState title={t(m.runHistory)} detail={t(m.mobileEmptyRuns)} />
      ) : (
        <GroupedCard title={`${t(m.runHistory)} (${recorded.length})`}>
          {recorded.map((run, index) => {
            const sha = (run.mergedSha ?? run.headSha)?.slice(0, 8);
            const detail = [run.model, run.branch, sha, new Date(run.createdAt).toLocaleString()]
              .filter(Boolean)
              .join(" · ");
            return (
              <GroupedRow
                key={run.id}
                icon={CommandLineIcon}
                title={`${t(m.runHistoryItem, { number: recorded.length - index })} · ${run.executor}`}
                detail={detail}
                detailLines={2}
                last={index === recorded.length - 1}
                accessory={<RunStatus status={run.status} deliveryMode={run.deliveryMode} />}
                onPress={() =>
                  router.push({ pathname: "/runs/[runId]", params: { taskId, runId: run.id } })
                }
              />
            );
          })}
        </GroupedCard>
      )}
    </Section>
  );
}

const styles = StyleSheet.create({
  promptBox: {
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
});
