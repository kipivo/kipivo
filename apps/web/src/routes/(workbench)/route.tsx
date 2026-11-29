import { useLocale } from "@kipivo/i18n";
import { publicLoadingWorkspace } from "@kipivo/i18n/messages";
import { Notice } from "@kipivo/ui";
import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import { AppShell } from "../../app-shell";
import { useBrowserSession } from "../../auth";
import { BrowserSignIn } from "../../browser-sign-in";

import { preflightSession } from "../../session-preflight";

const SignedInWorkbench = lazy(() => import("../../signed-in-workbench"));

export const Route = createFileRoute("/(workbench)")({
  loader: () => (import.meta.env.SSR ? preflightSession() : undefined),
  component: WorkbenchLayout,
});

function WorkbenchLayout() {
  return (
    <AppShell initialSession={Route.useLoaderData()}>
      <WorkbenchSessionGate />
    </AppShell>
  );
}

function WorkbenchSessionGate() {
  const locale = useLocale();
  const session = useBrowserSession();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (session === "signed-in") {
    if (!mounted)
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
