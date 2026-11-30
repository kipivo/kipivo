import { Task } from "@kipivo/blocks";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute(
  "/(console)/console/workspaces/$workspaceId/projects/$projectId/tasks/$taskId/",
)({
  component: Page,
});

function Page() {
  const params = Route.useParams();
  return <Task {...params} />;
}
