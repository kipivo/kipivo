import { useLocale } from "@kipivo/i18n";
import { publicLoadingWorkspace } from "@kipivo/i18n/messages";
import { Notice } from "@kipivo/ui";
import { createFileRoute, redirect, useLocation } from "@tanstack/react-router";
import { startTransition, Suspense, useEffect, useState } from "react";
import { AppShell } from "../../../layouts/app-shell";
import { AuthLayout } from "../../../layouts/auth-layout";
import { useBrowserSession } from "../../../features/auth/auth";
import { BrowserAuth } from "../../../features/auth/browser-auth";
import { preflightSession } from "../../../features/console/session-preflight";
import {
  preloadConsole,
  preloadWorkspaceIndex,
  SignedInConsole,
} from "../../../features/console/console-components";

export const Route = createFileRoute("/(console)/console")({
  loader: async ({ location }) => {
    if (!import.meta.env.SSR) return;
    const isHome = ["/console", "/console/"].includes(location.pathname);
    const data = await preflightSession({ data: isHome });
    if (isHome && data?.session === "signed-in") {
      const target =
        data.workspaces?.find((workspace) => workspace.isPersonal) ?? data.workspaces?.[0];
      if (target)
        throw redirect({
          to: "/console/workspaces/$workspaceId",
          params: { workspaceId: target.id },
          headers: { "cache-control": "no-store" },
        });
      await Promise.all([preloadConsole(), preloadWorkspaceIndex()]);
    }
    return data;
  },
  component: ConsoleLayout,
});

function ConsoleLayout() {
  return (
    <AppShell initialSession={Route.useLoaderData()?.session}>
      <ConsoleSessionGate />
    </AppShell>
  );
}

function ConsoleSessionGate() {
  const locale = useLocale();
  const session = useBrowserSession();
  const { href, pathname } = useLocation();
  const isHome = pathname === "/console" || pathname === "/console/";
  const [mounted, setMounted] = useState(false);
  // Keep the server-rendered content in place while the lazy console hydrates.
  useEffect(() => startTransition(() => setMounted(true)), []);
  if (session === "signed-in") {
    if (!mounted && !isHome)
      return (
        <main id="main" tabIndex={-1}>
          <Notice>{publicLoadingWorkspace({}, { locale })}</Notice>
        </main>
      );
    return (
      <Suspense
        fallback={
          <main id="main" tabIndex={-1}>
            <Notice>{publicLoadingWorkspace({}, { locale })}</Notice>
          </main>
        }
      >
        <SignedInConsole />
      </Suspense>
    );
  }
  return (
    <AuthLayout>
      <BrowserAuth search={{ returnTo: href }} />
    </AuthLayout>
  );
}
