import { MotionRoot } from "@kipivo/ui/motion";
import { ConsoleLayout, ConsoleProvider } from "@kipivo/blocks";
import { getRouteApi, Outlet, useParams, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { createBrowserHost, useBrowserAccount } from "./auth";
import { useConsoleNavigation } from "./router";

const consoleRoute = getRouteApi("/(console)/console");

export default function SignedInConsole() {
  const { origin } = useRouter();
  const [host] = useState(() => createBrowserHost(origin));
  const navigation = useConsoleNavigation();
  const account = useBrowserAccount();
  const workspaceId = useParams({ strict: false, select: (params) => params.workspaceId });
  const initialWorkspaces = consoleRoute.useLoaderData()?.workspaces;
  return (
    <MotionRoot>
      <ConsoleProvider host={host} navigation={navigation} account={account}>
        <ConsoleLayout workspaceId={workspaceId} initialWorkspaces={initialWorkspaces}>
          <Outlet />
        </ConsoleLayout>
      </ConsoleProvider>
    </MotionRoot>
  );
}
