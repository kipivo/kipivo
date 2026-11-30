import { useProjects } from "@kipivo/client/react";
import { useRouter } from "expo-router";
import { useSession } from "../session";
import { EmptyState, GroupedCard, GroupedRow, LoadError, Pending, useCopy } from "../ui";
import { TabPage } from "./page";

export function DiscoverScreen() {
  const { client, workspaceId } = useSession();
  const projects = useProjects(client, workspaceId);
  const router = useRouter();
  const t = useCopy();
  return (
    <TabPage title={t("mobile.discover")} scroll>
      <GroupedCard>
        <GroupedRow
          title={t("mobile.botExperts")}
          icon="smart-toy"
          onPress={() => router.push("/bots")}
        />
        <GroupedRow
          title={t("botSettings.skills")}
          icon="extension"
          onPress={() => router.push("/skills")}
        />
        <GroupedRow
          title={t("mobile.connectors")}
          icon="cable"
          onPress={() => router.push("/connectors")}
        />
        <GroupedRow
          title={t("files.title")}
          icon="folder-open"
          onPress={() => router.push("/files")}
        />
      </GroupedCard>
      <GroupedCard title={t("mobile.projects")}>
        {projects.isPending ? (
          <Pending />
        ) : projects.isError ? (
          <LoadError retry={projects.refetch} />
        ) : projects.data.length ? (
          projects.data.map((project) => (
            <GroupedRow
              key={project.id}
              title={project.name}
              detail={project.defaultBranch}
              icon="folder-open"
              onPress={() =>
                router.push({
                  pathname: "/projects/[projectId]",
                  params: { projectId: project.id, workspaceId },
                })
              }
            />
          ))
        ) : (
          <EmptyState title={t("mobile.emptyProjects")} />
        )}
      </GroupedCard>
    </TabPage>
  );
}
