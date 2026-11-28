import { workbenchParams, Notice } from "@kipivo/blocks";
import { createFileRoute, Outlet, notFound } from "@tanstack/react-router";

export const Route = createFileRoute("/(workbench)/workspaces/$workspaceId/projects/$projectId")({
  params: {
    parse: (raw) => {
      const parsed = workbenchParams.project.safeParse(raw);
      if (!parsed.success) throw notFound();
      return parsed.data;
    },
  },
  notFoundComponent: () => <Notice>Page not found.</Notice>,
  component: Outlet,
});
