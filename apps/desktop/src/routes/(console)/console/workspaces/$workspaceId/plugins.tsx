import { Plugins } from "@kipivo/blocks/plugins";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/plugins")({
  component: Page,
});

function Page() {
  const { workspaceId } = Route.useParams();
  return <Plugins key={workspaceId} workspaceId={workspaceId} />;
}
