import type { ReactNode } from "react";
import { BrowserSessionProvider } from "./auth";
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
      <BrowserSessionProvider initialSession={initialSession}>{children}</BrowserSessionProvider>
      <WebLanguageFooter />
    </>
  );
}
