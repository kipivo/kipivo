import { Workspace, workbenchParams, Notice, workbenchSearch } from "@kipivo/blocks";
import { createFileRoute, Outlet, notFound } from "@tanstack/react-router";

export const Route = createFileRoute("/(workbench)/workspaces/$workspaceId")({
  validateSearch: workbenchSearch,
  params: {
    parse: (raw) => {
      const parsed = workbenchParams.workspace.safeParse(raw);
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
