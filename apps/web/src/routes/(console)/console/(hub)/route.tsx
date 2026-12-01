import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ConsoleHubLayout } from "../../../../console-components";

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
