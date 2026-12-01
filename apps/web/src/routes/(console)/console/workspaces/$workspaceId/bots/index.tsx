import { BotsEmpty } from "@kipivo/blocks";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/bots/")({
  component: Page,
});

function Page() {
  return <BotsEmpty {...Route.useParams()} />;
}
