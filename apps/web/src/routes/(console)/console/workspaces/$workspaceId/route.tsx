import { ConsoleHubLayout, WorkspaceShell } from "@kipivo/blocks";
import { consoleParams, consoleSearch } from "@kipivo/blocks/console-paths";
import { Notice } from "@kipivo/ui";
import { createFileRoute, Outlet, notFound } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId")({
  validateSearch: consoleSearch,
  params: {
    parse: (raw) => {
      const parsed = consoleParams.workspace.safeParse(raw);
      if (!parsed.success) throw notFound();
      return parsed.data;
    },
  },
  notFoundComponent: () => (
    <ConsoleHubLayout>
      <Notice>Page not found.</Notice>
    </ConsoleHubLayout>
  ),
  component: WorkspaceRoute,
});

function WorkspaceRoute() {
  const { workspaceId } = Route.useParams();
  return (
    <WorkspaceShell workspaceId={workspaceId}>
      <Outlet />
    </WorkspaceShell>
  );
}
