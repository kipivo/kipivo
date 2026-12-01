import { consoleParams, consoleSearch } from "@kipivo/blocks/console-paths";
import { ConsoleNotFound } from "@kipivo/blocks";
import { createFileRoute, Outlet, notFound } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId")({
  validateSearch: consoleSearch,
  params: {
    parse: (raw) => {
      const parsed = consoleParams.workspace.safeParse(raw);
      if (!parsed.success) throw notFound();
      return parsed.data;
    },
  },
  notFoundComponent: ConsoleNotFound,
  component: Outlet,
});
