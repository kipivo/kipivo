import { WorkspaceIndex, consoleSearch } from "@kipivo/blocks";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/(hub)/")({
  validateSearch: consoleSearch,
  component: WorkspaceIndex,
});
