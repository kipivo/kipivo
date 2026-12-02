import { useLocale, useSetLocale } from "@kipivo/i18n";
import { language, publicSkip } from "@kipivo/i18n/messages";
import { isLocale } from "@kipivo/i18n/runtime";
import { LanguageFooter, SkipLink } from "@kipivo/ui";
import { useSystemTheme } from "@kipivo/ui/hooks/document-theme";
import { HeadContent, Scripts, useLocation } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { DesktopDispatchWindow } from "../features/desktop/quick-dispatch";
import { DesktopUpdate } from "../features/desktop/desktop-update";
import { useInitializeLocale } from "../locale";
import {
  DesktopSessionProvider,
  DesktopTitlebar,
  useDesktopSession,
} from "../features/desktop/session";

const options = [
  { value: "en", label: "English", lang: "en" },
  { value: "zh", label: "简体中文", lang: "zh" },
];

function DesktopLanguageControl() {
  const locale = useLocale();
  const setLocale = useSetLocale();
  const { host } = useDesktopSession();
  const inConsole = useLocation({
    select: ({ pathname }) => pathname === "/console" || pathname.startsWith("/console/"),
  });
  if (host && inConsole) return null;
  return (
    <LanguageFooter
      label={language({}, { locale })}
      value={locale}
      options={options}
      onChange={(value) => {
        if (isLocale(value)) setLocale(value);
      }}
    />
  );
}

export function DesktopDocument({ children }: { children: ReactNode }) {
  useSystemTheme();
  const locale = useLocale();
  useInitializeLocale();
  const [dispatch, setDispatch] = useState(false);
  useEffect(() => {
    void import("@tauri-apps/api/webviewWindow")
      .then(({ getCurrentWebviewWindow }) =>
        setDispatch(getCurrentWebviewWindow().label === "dispatch"),
      )
      .catch(() => undefined);
  }, []);
  return (
    <html lang={locale}>
      <head>
        <HeadContent />
      </head>
      <body>
        <SkipLink href="#main" label={publicSkip({}, { locale })} />
        <DesktopSessionProvider>
          {dispatch ? (
            <DesktopDispatchWindow />
          ) : (
            <>
              <DesktopTitlebar />
              <DesktopUpdate />
              {children}
              <DesktopLanguageControl />
            </>
          )}
        </DesktopSessionProvider>
        <Scripts />
      </body>
    </html>
  );
}
