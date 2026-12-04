import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { GitBranchIcon, TaskDone01Icon } from "@kipivo/icons";
import { useProjects, useTasks } from "@kipivo/client/react";
import { useCachedEvidence, useConnectionAvailable } from "../../offline-store";
import { id } from "@kipivo/protocol";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { ProjectReviewerSetting } from "../../project-reviewer-setting";
import { MergeStrategySetting } from "../../merge-strategy-setting";
import { useSession } from "../../session";
import {
  Action,
  EmptyState,
  GroupedCard,
  GroupedRow,
  LoadError,
  Pending,
  Screen,
  Section,
  SegmentedControl,
} from "../../ui";

export default function Project() {
  const parsed = id.safeParse(useLocalSearchParams().projectId);
  return <Screen>{parsed.success ? <Tasks projectId={parsed.data} /> : <LoadError />}</Screen>;
}

function Tasks({ projectId }: { projectId: string }) {
  const { client, workspaceId } = useSession();
  const projects = useProjects(client, workspaceId);
  const tasks = useTasks(client, workspaceId, projectId);
  const { t } = useLocale();
  const router = useRouter();
  const online = useConnectionAvailable();
  const [tab, setTab] = useState<"tasks" | "settings">("tasks");
  const project = useCachedEvidence(
    "project",
    projectId,
    projects.data?.find((value) => value.id === projectId),
    !online,
  );
  const taskRows = useCachedEvidence("task", projectId, tasks.data, !online);
  const showSettings = Boolean(project && online);
  const activeTab = showSettings ? tab : "tasks";

  return (
    <Section>
      {project && <Stack.Screen options={{ title: project.name }} />}
      {showSettings && (
        <SegmentedControl
          label={project?.name ?? t(m.commandProject)}
          values={[t(m.projectTasks), t(m.projectSettings)]}
          selectedIndex={activeTab === "settings" ? 1 : 0}
          onSelect={(index) => setTab(index === 1 ? "settings" : "tasks")}
        />
      )}
      {activeTab === "settings" && project ? (
        <>
          <GroupedCard>
            <GroupedRow
              icon={GitBranchIcon}
              title={t(m.botBranch)}
              value={project.defaultBranch ?? t(m.projectKindDirectory)}
              last
            />
          </GroupedCard>
          {project.kind !== "directory" && <MergeStrategySetting project={project} />}
          <ProjectReviewerSetting project={project} />
        </>
      ) : !taskRows && tasks.isPending && online ? (
        <Pending />
      ) : !taskRows ? (
        <LoadError retry={tasks.refetch} />
      ) : (
        <>
          <Action
            onPress={() => router.push({ pathname: "/dispatch", params: { projectId } })}
            label={t(m.mobileDispatch)}
          />
          {!taskRows.length ? (
            <EmptyState title={t(m.projectTasksEmpty)} detail={t(m.mobileEmptyTasks)} />
          ) : (
            <GroupedCard title={`${t(m.projectTasks)} (${taskRows.length})`}>
              {taskRows.map((task, index) => (
                <GroupedRow
                  key={task.id}
                  icon={TaskDone01Icon}
                  title={task.title}
                  detail={task.prompt !== task.title ? task.prompt : undefined}
                  detailLines={2}
                  last={index === taskRows.length - 1}
                  onPress={() =>
                    router.push({
                      pathname: "/tasks/[taskId]",
                      params: { taskId: task.id, projectId },
                    })
                  }
                />
              ))}
            </GroupedCard>
          )}
        </>
      )}
    </Section>
  );
}
