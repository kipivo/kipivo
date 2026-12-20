import { getClientLocale, LocaleProvider, useLocale } from "@kipivo/i18n/desktop";
import { ThemeProvider, VoidmixProvider } from "@kipivo/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Chat } from "./features/chat/chat.tsx";
import "./styles.css";

function Desktop() {
  const { locale, dir } = useLocale();
  return (
    <VoidmixProvider locale={locale} dir={dir}>
      <ThemeProvider attribute="data-theme" storageKey="kipivo.theme" defaultTheme="system">
        <Chat />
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
