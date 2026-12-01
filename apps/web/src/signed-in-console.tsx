import { MotionRoot } from "@kipivo/ui/motion";
import { ConsoleLayout, ConsoleProvider } from "@kipivo/blocks";
import { consoleParams } from "@kipivo/blocks/console-paths";
import { Outlet, useParams, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { createBrowserHost, useBrowserAccount } from "./auth";
import { useConsoleNavigation } from "./router";

export default function SignedInConsole() {
  const { origin } = useRouter();
  const [host] = useState(() => createBrowserHost(origin));
  const navigation = useConsoleNavigation();
  const account = useBrowserAccount();
  const workspace = consoleParams.workspace.safeParse(useParams({ strict: false }));
  return (
    <MotionRoot>
      <ConsoleProvider host={host} navigation={navigation} account={account}>
        <ConsoleLayout workspaceId={workspace.data?.workspaceId}>
          <Outlet />
        </ConsoleLayout>
      </ConsoleProvider>
    </MotionRoot>
  );
}
