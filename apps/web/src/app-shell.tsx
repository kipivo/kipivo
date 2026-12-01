import type { ReactNode } from "react";
import { useLocation } from "@tanstack/react-router";
import { BrowserSessionProvider, useBrowserSession } from "./auth";
import { WebLanguageFooter } from "./language-footer";

export function AppShell({
  children,
  initialSession,
}: {
  children: ReactNode;
  initialSession?: "signed-in" | "signed-out";
}) {
  return (
    <>
      <BrowserSessionProvider initialSession={initialSession}>
        {children}
        <LanguageControl />
      </BrowserSessionProvider>
    </>
  );
}

function LanguageControl() {
  const inWorkspace = useLocation({
    select: ({ pathname }) => /^\/console\/workspaces\/[^/]+/.test(pathname),
  });
  const session = useBrowserSession();
  return inWorkspace && session === "signed-in" ? null : <WebLanguageFooter />;
}
