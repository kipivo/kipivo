import { BotActivity } from "@kipivo/blocks";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/activity")({
  component: Page,
});

function Page() {
  const params = Route.useParams();
  return <BotActivity key={params.workspaceId} {...params} />;
}
