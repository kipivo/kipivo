import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useRuns } from "@kipivo/client/react";
import { useCachedEvidence, useConnectionAvailable } from "../../offline-store";
import { id } from "@kipivo/protocol";
import { useLocalSearchParams, useRouter } from "expo-router";
import { RunStatus } from "../../run-status";
import { useSession } from "../../session";
import { Action, Body, LoadError, Pending, Row, Screen, Section } from "../../ui";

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
  const { t } = useLocale();
  const router = useRouter();
  const online = useConnectionAvailable();
  const recorded = useCachedEvidence("task", taskId, runs.data, !online);
  if (!recorded && runs.isPending && online) return <Pending />;
  if (!recorded) return <LoadError retry={runs.refetch} />;
  return (
    <Section>
      {projectId && (
        <Action
          label={t(m.mobileStartRun)}
          onPress={() => router.push({ pathname: "/dispatch", params: { projectId, taskId } })}
        />
      )}
      {!recorded.length && <Body tone="muted">{t(m.mobileEmptyRuns)}</Body>}
      {recorded.map((run) => (
        <Row
          key={run.id}
          title={run.executor}
          detail={new Date(run.createdAt).toLocaleString()}
          badge={<RunStatus status={run.status} deliveryMode={run.deliveryMode} />}
          onPress={() =>
            router.push({ pathname: "/runs/[runId]", params: { taskId, runId: run.id } })
          }
        />
      ))}
    </Section>
  );
}
