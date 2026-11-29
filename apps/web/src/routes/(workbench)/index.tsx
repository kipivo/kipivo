import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { z } from "zod";
import { WorkspaceIndex } from "../../workbench-components";

const workbenchRoute = getRouteApi("/(workbench)");

export const Route = createFileRoute("/(workbench)/")({
  validateSearch: z.object({}),
  component: Home,
});

function Home() {
  return <WorkspaceIndex initialWorkspaces={workbenchRoute.useLoaderData()?.workspaces} />;
}
