import { Tasks } from "@kipivo/blocks/tasks";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute(
  "/(console)/console/workspaces/$workspaceId/projects/$projectId/",
)({
  component: Page,
});

function Page() {
  const params = Route.useParams();
  return <Tasks {...params} />;
}
