import { Integrations } from "@kipivo/blocks/integrations";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/integrations")({
  component: Page,
});

function Page() {
  const params = Route.useParams();
  return <Integrations {...params} />;
}
