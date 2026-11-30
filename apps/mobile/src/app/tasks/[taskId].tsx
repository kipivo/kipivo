import { useRuns } from "@kipivo/client/react";
import { id } from "@kipivo/protocol";
import { useLocalSearchParams, useRouter } from "expo-router";
import { RunStatus } from "../../run-status";
import { useSession } from "../../session";
import { Action, Body, LoadError, Pending, Row, Screen, Section, useCopy } from "../../ui";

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
  const t = useCopy();
  const router = useRouter();
  if (runs.isPending) return <Pending />;
  if (runs.isError) return <LoadError retry={runs.refetch} />;
  return (
    <Section>
      {projectId && (
        <Action
          label={t("mobile.startRun")}
          onPress={() => router.push({ pathname: "/dispatch", params: { projectId, taskId } })}
        />
      )}
      {!runs.data.length && <Body tone="muted">{t("mobile.emptyRuns")}</Body>}
      {runs.data.map((run) => (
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
