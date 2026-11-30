import { ConsoleLayout, ConsoleProvider, consoleParams } from "@kipivo/blocks";
import { createFileRoute, Outlet, useParams } from "@tanstack/react-router";
import { TrayReviews } from "../../../tray-reviews";
import { useConsoleNavigation } from "../../../router";
import { DesktopSignIn, useDesktopSession } from "../../../session";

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
  const workspace = consoleParams.workspace.safeParse(useParams({ strict: false }));
  if (!host) return <SignInShell />;
  return (
    <ConsoleProvider host={host} navigation={navigation}>
      <TrayReviews />
      <ConsoleLayout workspaceId={workspace.data?.workspaceId}>
        <Outlet />
      </ConsoleLayout>
    </ConsoleProvider>
  );
}
