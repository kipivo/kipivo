import { createFileRoute } from "@tanstack/react-router";
import { lazy } from "react";
import { z } from "zod";

const WorkspaceIndex = lazy(async () => ({
  default: (await import("@kipivo/blocks")).WorkspaceIndex,
}));

export const Route = createFileRoute("/(workbench)/")({
  validateSearch: z.object({}),
  component: WorkspaceIndex,
});
