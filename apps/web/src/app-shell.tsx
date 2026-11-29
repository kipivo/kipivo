import type { ReactNode } from "react";
import { BrowserSessionProvider } from "./auth";
import { WebLanguageFooter } from "./language-footer";

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <>
      <BrowserSessionProvider>{children}</BrowserSessionProvider>
      <WebLanguageFooter />
    </>
  );
}
