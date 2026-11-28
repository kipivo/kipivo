import { WorkbenchHeader, WorkbenchProvider } from "@kipivo/blocks";
import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useState } from "react";
import { BrowserSignIn, createBrowserHost, useBrowserSession } from "../../auth";
import { useWorkbenchNavigation } from "../../router";

export const Route = createFileRoute("/(workbench)")({ component: WorkbenchLayout });

function WorkbenchLayout() {
  const session = useBrowserSession();
  if (session === "signed-in") return <SignedInWorkbench />;
  return (
    <main id="main" tabIndex={-1}>
      <BrowserSignIn />
    </main>
  );
}

function SignedInWorkbench() {
  const [host] = useState(createBrowserHost);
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
