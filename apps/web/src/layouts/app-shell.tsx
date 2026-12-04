import type { ReactNode } from "react";
import { useLocation } from "@tanstack/react-router";
import { BrowserSessionProvider, useBrowserSession } from "../features/auth/auth";
import { WebLanguageFooter } from "../components/language-footer";

export function AppShell({
  children,
  initialSession,
  hideLanguageFooter = false,
}: {
  children: ReactNode;
  initialSession?: "signed-in" | "signed-out";
  hideLanguageFooter?: boolean;
}) {
  return (
    <>
      <BrowserSessionProvider initialSession={initialSession}>
        {children}
        {!hideLanguageFooter && <LanguageControl />}
      </BrowserSessionProvider>
    </>
  );
}

function LanguageControl() {
  const inConsole = useLocation({
    select: ({ pathname }) => pathname === "/console" || pathname.startsWith("/console/"),
  });
  const session = useBrowserSession();
  return inConsole && session === "signed-in" ? null : <WebLanguageFooter />;
}
