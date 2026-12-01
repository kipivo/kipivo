import { MotionRoot } from "@kipivo/ui/motion";
import { ConsoleProvider } from "@kipivo/blocks";
import { Outlet, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { createBrowserHost, useBrowserAccount } from "./auth";
import { useConsoleNavigation } from "./router";

export default function SignedInConsole() {
  const { origin } = useRouter();
  const [host] = useState(() => createBrowserHost(origin));
  const navigation = useConsoleNavigation();
  const account = useBrowserAccount();
  return (
    <MotionRoot>
      <ConsoleProvider host={host} navigation={navigation} account={account}>
        <Outlet />
      </ConsoleProvider>
    </MotionRoot>
  );
}
