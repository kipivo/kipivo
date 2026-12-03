import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useProjects } from "@kipivo/client/react";
import { useRouter } from "expo-router";
import { useSession } from "../session";
import { EmptyState, GroupedCard, GroupedRow, LoadError, Pending } from "../ui";
import { TabPage } from "./page";

export function DiscoverScreen() {
  const { client, workspaceId } = useSession();
  const projects = useProjects(client, workspaceId);
  const router = useRouter();
  const { t } = useLocale();
  return (
    <TabPage title={t(m.mobileDiscover)} scroll>
      <GroupedCard>
        <GroupedRow
          title={t(m.mobileBotExperts)}
          icon="smart-toy"
          onPress={() => router.push("/bots")}
        />
        <GroupedRow
          title={t(m.botSettingsSkills)}
          icon="extension"
          onPress={() => router.push("/skills")}
        />
        <GroupedRow
          title={t(m.mobileConnectors)}
          icon="cable"
          onPress={() => router.push("/connectors")}
        />
        <GroupedRow
          title={t(m.fileLibraryTitle)}
          icon="folder-open"
          onPress={() => router.push("/files")}
        />
      </GroupedCard>
      <GroupedCard title={t(m.mobileProjects)}>
        {projects.isPending ? (
          <Pending />
        ) : projects.isError ? (
          <LoadError retry={projects.refetch} />
        ) : projects.data.length ? (
          projects.data.map((project) => (
            <GroupedRow
              key={project.id}
              title={project.name}
              detail={project.defaultBranch ?? t(m.projectKindDirectory)}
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
          <EmptyState title={t(m.mobileEmptyProjects)} />
        )}
      </GroupedCard>
    </TabPage>
  );
}
