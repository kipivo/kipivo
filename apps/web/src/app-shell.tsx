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
  const settings = useLocation({
    select: ({ pathname }) => /^\/console\/workspaces\/[^/]+\/settings\/?$/.test(pathname),
  });
  const session = useBrowserSession();
  return settings && session === "signed-in" ? null : <WebLanguageFooter />;
}
