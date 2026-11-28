import { workbenchParams } from "@kipivo/blocks/workbench-paths";
import { Notice } from "@kipivo/ui";
import { createFileRoute, Outlet, notFound } from "@tanstack/react-router";

export const Route = createFileRoute(
  "/(workbench)/workspaces/$workspaceId/projects/$projectId/tasks/$taskId",
)({
  params: {
    parse: (raw) => {
      const parsed = workbenchParams.task.safeParse(raw);
      if (!parsed.success) throw notFound();
      return parsed.data;
    },
  },
  notFoundComponent: () => <Notice>Page not found.</Notice>,
  component: Outlet,
});
