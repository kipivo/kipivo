import { Task } from "@kipivo/blocks/tasks";
import { consoleParams } from "@kipivo/blocks/console-paths";
import { ConsoleNotFound } from "@kipivo/blocks";
import { createFileRoute, notFound } from "@tanstack/react-router";

export const Route = createFileRoute(
  "/(console)/console/workspaces/$workspaceId/projects/$projectId/tasks/$taskId/runs/$runId",
)({
  params: {
    parse: (raw) => {
      const parsed = consoleParams.run.safeParse(raw);
      if (!parsed.success) throw notFound();
      return parsed.data;
    },
  },
  notFoundComponent: ConsoleNotFound,
  component: Page,
});

function Page() {
  const params = Route.useParams();
  return <Task {...params} />;
}
