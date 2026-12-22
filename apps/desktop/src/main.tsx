import { getClientLocale, LocaleProvider, useLocale } from "@kipivo/i18n/desktop";
import { ThemeProvider, VoidmixProvider } from "@kipivo/ui";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { DesktopAccount } from "./features/account/desktop-account.js";
import { Chat } from "./features/chat/chat.js";
import { SettingsWindow } from "./features/chat/settings.js";
import { useTerminalPanel } from "./features/terminal/use-terminal-panel.js";
import { initializePreferences, settingsChannel } from "./lib/agent.js";
import { isDesktop, isDesktopWeb } from "./lib/runtime.js";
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

const channel = isDesktop ? settingsChannel() : undefined;
const memory = { read: () => null, write: () => {} };

function Desktop({ theme, persistent }: { theme?: string; persistent: boolean }) {
  const { locale, dir } = useLocale();
  return (
    <VoidmixProvider locale={locale} dir={dir}>
      <ThemeProvider
        attribute="data-theme"
        storageKey="kipivo.theme"
        defaultTheme="system"
        initialTheme={theme}
        syncTabs={!persistent}
        storageAdapter={persistent ? memory : undefined}
      >
        {channel ? (
          <SettingsWindow channel={channel} />
        ) : isDesktop || isDesktopWeb ? (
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

async function start() {
  const initial = isDesktop && !channel ? await initializePreferences() : null;
  const persistent = !!channel || !!initial?.database;
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <LocaleProvider locale={initial?.locale ?? getClientLocale()} persist={!persistent}>
        <Desktop theme={initial?.theme ?? undefined} persistent={persistent} />
      </LocaleProvider>
    </StrictMode>,
  );
}

void start();
