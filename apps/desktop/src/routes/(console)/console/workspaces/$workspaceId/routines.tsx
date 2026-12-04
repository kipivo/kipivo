import { WorkspaceRoutines } from "@kipivo/blocks/routines";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/routines")({
  component: Page,
});

function Page() {
  const { workspaceId } = Route.useParams();
  return <WorkspaceRoutines key={workspaceId} workspaceId={workspaceId} />;
}
