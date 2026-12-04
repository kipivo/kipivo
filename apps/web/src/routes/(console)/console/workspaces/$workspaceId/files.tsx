import { FileLibrary } from "@kipivo/blocks/files";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/files")({
  component: Page,
});

function Page() {
  const { workspaceId } = Route.useParams();
  return <FileLibrary key={workspaceId} workspaceId={workspaceId} />;
}
