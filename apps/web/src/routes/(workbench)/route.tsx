import { Notice } from "@kipivo/ui";
import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { BrowserSignIn, useBrowserSession } from "../../auth";

const SignedInWorkbench = lazy(() => import("../../signed-in-workbench"));

export const Route = createFileRoute("/(workbench)")({ component: WorkbenchLayout });

function WorkbenchLayout() {
  const session = useBrowserSession();
  if (session === "signed-in") {
    return (
      <Suspense
        fallback={
          <main id="main" tabIndex={-1}>
            <Notice>Loading workspace…</Notice>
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
