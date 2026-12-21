import { getClientLocale, LocaleProvider, useLocale } from "@kipivo/i18n/desktop";
import { ThemeProvider, VoidmixProvider } from "@kipivo/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DesktopAccount } from "./features/account/desktop-account.tsx";
import { Chat } from "./features/chat/chat.tsx";
import { useTerminalPanel } from "./features/terminal/use-terminal-panel.tsx";
import { isDesktop, isDesktopWeb } from "./lib/runtime.ts";
import "./styles.css";

function Desktop() {
  const { locale, dir } = useLocale();
  const terminal = useTerminalPanel(isDesktop);
  return (
    <VoidmixProvider locale={locale} dir={dir}>
      <ThemeProvider attribute="data-theme" storageKey="kipivo.theme" defaultTheme="system">
        <Chat account={isDesktop || isDesktopWeb ? <DesktopAccount /> : null} terminal={terminal} />
      </ThemeProvider>
    </VoidmixProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LocaleProvider locale={getClientLocale()}>
      <Desktop />
    </LocaleProvider>
  </StrictMode>,
);
