import { AccountSettings } from "@kipivo/blocks";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/settings")({
  component: Page,
});

function Page() {
  const params = Route.useParams();
  return <AccountSettings {...params} />;
}
