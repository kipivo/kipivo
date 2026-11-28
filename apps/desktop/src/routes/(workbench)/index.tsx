import { WorkspaceIndex, workbenchSearch } from "@kipivo/blocks";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(workbench)/")({
  validateSearch: workbenchSearch,
  component: WorkspaceIndex,
});
