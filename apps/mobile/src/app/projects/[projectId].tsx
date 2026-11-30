import { useProjects, useTasks } from "@kipivo/client/react";
import { id } from "@kipivo/protocol";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { ProjectReviewerSetting } from "../../project-reviewer-setting";
import { MergeStrategySetting } from "../../merge-strategy-setting";
import { useSession } from "../../session";
import { Action, Body, LoadError, Pending, Row, Screen, Section, useCopy } from "../../ui";

export default function Project() {
  const parsed = id.safeParse(useLocalSearchParams().projectId);
  return <Screen>{parsed.success ? <Tasks projectId={parsed.data} /> : <LoadError />}</Screen>;
}

function Tasks({ projectId }: { projectId: string }) {
  const { client, workspaceId } = useSession();
  const projects = useProjects(client, workspaceId);
  const tasks = useTasks(client, workspaceId, projectId);
  const t = useCopy();
  const router = useRouter();
  const project = projects.data?.find((value) => value.id === projectId);
  return (
    <Section>
      {project && (
        <>
          <Stack.Screen options={{ title: project.name }} />
          <MergeStrategySetting project={project} />
          <ProjectReviewerSetting project={project} />
        </>
      )}
      {tasks.isPending ? (
        <Pending />
      ) : tasks.isError ? (
        <LoadError retry={tasks.refetch} />
      ) : (
        <>
          <Action
            onPress={() => router.push({ pathname: "/dispatch", params: { projectId } })}
            label={t("mobile.dispatch")}
          />
          {!tasks.data.length && <Body tone="muted">{t("mobile.emptyTasks")}</Body>}
          {tasks.data.map((task) => (
            <Row
              key={task.id}
              title={task.title}
              onPress={() =>
                router.push({ pathname: "/tasks/[taskId]", params: { taskId: task.id, projectId } })
              }
            />
          ))}
        </>
      )}
    </Section>
  );
}
