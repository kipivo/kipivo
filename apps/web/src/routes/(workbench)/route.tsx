import { useLocale } from "@kipivo/i18n";
import { publicLoadingWorkspace } from "@kipivo/i18n/messages";
import { Notice } from "@kipivo/ui";
import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { AppShell } from "../../app-shell";
import { useBrowserSession } from "../../auth";
import { BrowserSignIn } from "../../browser-sign-in";

const SignedInWorkbench = lazy(() => import("../../signed-in-workbench"));

export const Route = createFileRoute("/(workbench)")({ component: WorkbenchLayout });

function WorkbenchLayout() {
  return (
    <AppShell>
      <WorkbenchSessionGate />
    </AppShell>
  );
}

function WorkbenchSessionGate() {
  const locale = useLocale();
  const session = useBrowserSession();
  if (session === "signed-in") {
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
