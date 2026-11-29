import { useLocale } from "@kipivo/i18n";
import { publicLoadingWorkspace } from "@kipivo/i18n/messages";
import { Notice } from "@kipivo/ui";
import { createFileRoute, useLocation } from "@tanstack/react-router";
import { Suspense, useEffect, useState } from "react";
import { AppShell } from "../../app-shell";
import { useBrowserSession } from "../../auth";
import { BrowserSignIn } from "../../browser-sign-in";
import { preflightSession } from "../../session-preflight";
import {
  preloadWorkbench,
  preloadWorkspaceIndex,
  SignedInWorkbench,
} from "../../workbench-components";

export const Route = createFileRoute("/(workbench)")({
  loader: async ({ location }) => {
    if (!import.meta.env.SSR) return;
    const isHome = location.pathname === "/";
    const data = await preflightSession({ data: isHome });
    if (isHome && data?.session === "signed-in")
      await Promise.all([preloadWorkbench(), preloadWorkspaceIndex()]);
    return data;
  },
  component: WorkbenchLayout,
});

function WorkbenchLayout() {
  return (
    <AppShell initialSession={Route.useLoaderData()?.session}>
      <WorkbenchSessionGate />
    </AppShell>
  );
}

function WorkbenchSessionGate() {
  const locale = useLocale();
  const session = useBrowserSession();
  const isHome = useLocation({ select: (location) => location.pathname === "/" });
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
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
        <SignedInWorkbench />
      </Suspense>
    );
  }
  return (
    <main id="main" tabIndex={-1}>
      <BrowserSignIn />
    </main>
  );
}
