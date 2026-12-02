import { ConsoleLayout, ConsoleProvider } from "@kipivo/blocks";
import { createFileRoute, Outlet, useParams } from "@tanstack/react-router";
import { TrayReviews } from "../../../features/desktop/tray-reviews";
import { useConsoleNavigation } from "../../../router";
import { DesktopSignIn, useDesktopSession } from "../../../features/desktop/session";

export const Route = createFileRoute("/(console)/console")({
  component: ConsoleRoute,
  pendingComponent: SignInShell,
});

function SignInShell() {
  return (
    <main id="main" tabIndex={-1}>
      <DesktopSignIn />
    </main>
  );
}

function ConsoleRoute() {
  const { host } = useDesktopSession();
  const navigation = useConsoleNavigation();
  const workspaceId = useParams({ strict: false, select: (params) => params.workspaceId });
  if (!host) return <SignInShell />;
  return (
    <ConsoleProvider host={host} navigation={navigation}>
      <TrayReviews />
      <ConsoleLayout workspaceId={workspaceId}>
        <Outlet />
      </ConsoleLayout>
    </ConsoleProvider>
  );
}
