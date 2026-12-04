import { Projects } from "@kipivo/blocks/projects";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/")({
  component: Page,
});

function Page() {
  const params = Route.useParams();
  return <Projects {...params} />;
}
