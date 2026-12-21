import { getClientLocale, LocaleProvider, useLocale } from "@kipivo/i18n/desktop";
import { ThemeProvider, VoidmixProvider } from "@kipivo/ui";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { DesktopAccount } from "./features/account/desktop-account.tsx";
import { Chat } from "./features/chat/chat.tsx";
import { useTerminalPanel } from "./features/terminal/use-terminal-panel.tsx";
import { isDesktop, isDesktopWeb } from "./lib/runtime.ts";
import "./styles.css";

function Workspace({
  account,
  owner,
  switched,
}: {
  account: ReactNode;
  owner: string | null;
  switched: boolean;
}) {
  const terminal = useTerminalPanel(isDesktop);
  return <Chat account={account} terminal={terminal} owner={owner} switched={switched} />;
}

function Desktop() {
  const { locale, dir } = useLocale();
  return (
    <VoidmixProvider locale={locale} dir={dir}>
      <ThemeProvider attribute="data-theme" storageKey="kipivo.theme" defaultTheme="system">
        {isDesktop || isDesktopWeb ? (
          <DesktopAccount>
            {(account, owner, generation) => (
              <Workspace
                key={generation}
                account={account}
                owner={owner}
                switched={generation > 0}
              />
            )}
          </DesktopAccount>
        ) : (
          <Workspace account={null} owner={null} switched={false} />
        )}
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
