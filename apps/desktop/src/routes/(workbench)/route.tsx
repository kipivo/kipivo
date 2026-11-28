import { WorkbenchHeader, WorkbenchProvider } from "@kipivo/blocks";
import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useWorkbenchNavigation } from "../../router";
import { DesktopSignIn, useDesktopSession } from "../../session";

export const Route = createFileRoute("/(workbench)")({
  component: WorkbenchLayout,
  pendingComponent: SignInShell,
});

function SignInShell() {
  return (
    <main id="main" tabIndex={-1}>
      <DesktopSignIn />
    </main>
  );
}

function WorkbenchLayout() {
  const { host } = useDesktopSession();
  const navigation = useWorkbenchNavigation();
  if (!host) return <SignInShell />;
  return (
    <WorkbenchProvider host={host} navigation={navigation}>
      <WorkbenchHeader />
      <main id="main" tabIndex={-1} className="mx-auto max-w-7xl px-4 py-6 sm:px-8 sm:py-8">
        <Outlet />
      </main>
    </WorkbenchProvider>
  );
}
