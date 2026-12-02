import { createFileRoute } from "@tanstack/react-router";
import { redirectWorkspace } from "../features/desktop/legacy-workspace";

export const Route = createFileRoute("/workspaces/$workspaceId/$")({
  beforeLoad: redirectWorkspace,
});
