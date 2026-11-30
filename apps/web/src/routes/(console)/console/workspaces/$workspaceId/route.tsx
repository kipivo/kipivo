import { Workspace } from "@kipivo/blocks";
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
  notFoundComponent: () => <Notice>Page not found.</Notice>,
  component: Page,
});

function Page() {
  const params = Route.useParams();
  return (
    <Workspace {...params}>
      <Outlet />
    </Workspace>
  );
}
