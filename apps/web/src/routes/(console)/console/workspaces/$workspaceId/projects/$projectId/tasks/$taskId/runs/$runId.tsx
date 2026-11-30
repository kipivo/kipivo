import { Task } from "@kipivo/blocks";
import { consoleParams } from "@kipivo/blocks/console-paths";
import { Notice } from "@kipivo/ui";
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
  notFoundComponent: () => <Notice>Page not found.</Notice>,
  component: Page,
});

function Page() {
  const params = Route.useParams();
  return <Task {...params} />;
}
