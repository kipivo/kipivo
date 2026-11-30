import { ConsoleHeader, ConsoleProvider } from "@kipivo/blocks";
import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useConsoleNavigation } from "../../../router";
import { DesktopSignIn, useDesktopSession } from "../../../session";

export const Route = createFileRoute("/(console)/console")({
  component: ConsoleLayout,
  pendingComponent: SignInShell,
});

function SignInShell() {
  return (
    <main id="main" tabIndex={-1}>
      <DesktopSignIn />
    </main>
  );
}

function ConsoleLayout() {
  const { host } = useDesktopSession();
  const navigation = useConsoleNavigation();
  if (!host) return <SignInShell />;
  return (
    <ConsoleProvider host={host} navigation={navigation}>
      <ConsoleHeader />
      <main id="main" tabIndex={-1} className="mx-auto max-w-7xl px-4 py-6 sm:px-8 sm:py-8">
        <Outlet />
      </main>
    </ConsoleProvider>
  );
}
