import { ConsoleProvider } from "@kipivo/blocks";
import { createFileRoute, Outlet } from "@tanstack/react-router";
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
  if (!host) return <SignInShell />;
  return (
    <ConsoleProvider host={host} navigation={navigation}>
      <TrayReviews />
      <Outlet />
    </ConsoleProvider>
  );
}
