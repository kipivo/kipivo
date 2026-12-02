import { createFileRoute } from "@tanstack/react-router";
import { redirectWorkspace } from "../features/console/legacy-workspace";

export const Route = createFileRoute("/workspaces/$workspaceId/$")({
  beforeLoad: redirectWorkspace,
});
