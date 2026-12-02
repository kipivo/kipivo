import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { z } from "zod";
import { WorkspaceIndex } from "../../../../features/console/console-components";

const consoleRoute = getRouteApi("/(console)/console");

export const Route = createFileRoute("/(console)/console/(hub)/")({
  validateSearch: z.object({}),
  component: Home,
});

function Home() {
  return <WorkspaceIndex initialWorkspaces={consoleRoute.useLoaderData()?.workspaces} />;
}
