import { consoleParams } from "@kipivo/blocks/console-paths";
import { Notice } from "@kipivo/ui";
import { createFileRoute, Outlet, notFound } from "@tanstack/react-router";

export const Route = createFileRoute(
  "/(console)/console/workspaces/$workspaceId/projects/$projectId",
)({
  params: {
    parse: (raw) => {
      const parsed = consoleParams.project.safeParse(raw);
      if (!parsed.success) throw notFound();
      return parsed.data;
    },
  },
  notFoundComponent: () => <Notice>Page not found.</Notice>,
  component: Outlet,
});
