import { WorkspaceIndex } from "@kipivo/blocks";
import { consoleSearch } from "@kipivo/blocks/console-paths";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/(hub)/")({
  validateSearch: consoleSearch,
  component: WorkspaceIndex,
});
