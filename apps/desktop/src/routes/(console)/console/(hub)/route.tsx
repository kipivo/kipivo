import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/(hub)")({
  component: Outlet,
});
