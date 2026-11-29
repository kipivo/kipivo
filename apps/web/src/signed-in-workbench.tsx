import { WorkbenchHeader, WorkbenchProvider } from "@kipivo/blocks";
import { Outlet, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { createBrowserHost } from "./auth";
import { useWorkbenchNavigation } from "./router";

export default function SignedInWorkbench() {
  const { origin } = useRouter();
  const [host] = useState(() => createBrowserHost(origin));
  const navigation = useWorkbenchNavigation();
  return (
    <WorkbenchProvider host={host} navigation={navigation}>
      <WorkbenchHeader />
      <main id="main" tabIndex={-1} className="mx-auto max-w-7xl px-4 py-6 sm:px-8 sm:py-8">
        <Outlet />
      </main>
    </WorkbenchProvider>
  );
}
