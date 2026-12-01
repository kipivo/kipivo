import { ConsoleHubLayout } from "@kipivo/blocks";
import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/(hub)")({
  component: HubLayout,
});

function HubLayout() {
  return (
    <ConsoleHubLayout>
      <Outlet />
    </ConsoleHubLayout>
  );
}
