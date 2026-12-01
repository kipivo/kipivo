import { consoleParams } from "@kipivo/blocks/console-paths";
import { ConsoleNotFound } from "@kipivo/blocks";
import { createFileRoute, Outlet, notFound } from "@tanstack/react-router";

export const Route = createFileRoute(
  "/(console)/console/workspaces/$workspaceId/projects/$projectId/tasks/$taskId",
)({
  params: {
    parse: (raw) => {
      const parsed = consoleParams.task.safeParse(raw);
      if (!parsed.success) throw notFound();
      return parsed.data;
    },
  },
  notFoundComponent: ConsoleNotFound,
  component: Outlet,
});
