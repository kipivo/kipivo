import { Task } from "@kipivo/blocks";
import { workbenchParams } from "@kipivo/blocks/workbench-paths";
import { Notice } from "@kipivo/ui";
import { createFileRoute, notFound } from "@tanstack/react-router";

export const Route = createFileRoute(
  "/(workbench)/workspaces/$workspaceId/projects/$projectId/tasks/$taskId/runs/$runId",
)({
  params: {
    parse: (raw) => {
      const parsed = workbenchParams.run.safeParse(raw);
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
