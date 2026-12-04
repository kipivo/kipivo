import { Runners } from "@kipivo/blocks/runners";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/runners")({
  component: Page,
});

function Page() {
  const params = Route.useParams();
  return <Runners {...params} />;
}
