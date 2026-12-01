import { BotsShell } from "@kipivo/blocks";
import { createFileRoute, Outlet, useParams } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/bots")({
  component: BotsLayout,
});

function BotsLayout() {
  const { workspaceId } = Route.useParams();
  const botId = useParams({ strict: false, select: (params) => params.botId });
  return (
    <BotsShell workspaceId={workspaceId} botId={botId}>
      <Outlet />
    </BotsShell>
  );
}
