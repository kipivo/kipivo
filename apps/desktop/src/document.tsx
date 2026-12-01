import { useLocale, useSetLocale } from "@kipivo/i18n";
import { language, publicSkip } from "@kipivo/i18n/messages";
import { isLocale } from "@kipivo/i18n/runtime";
import { LanguageFooter, SkipLink } from "@kipivo/ui";
import { HeadContent, Scripts, useLocation } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { DesktopDispatchWindow } from "./quick-dispatch";
import { DesktopUpdate } from "./desktop-update";
import { useInitializeLocale } from "./locale";
import { DesktopSessionProvider, DesktopTitlebar } from "./session";

const options = [
  { value: "en", label: "English", lang: "en" },
  { value: "zh", label: "简体中文", lang: "zh" },
];

export function DesktopDocument({ children }: { children: ReactNode }) {
  const locale = useLocale();
  const setLocale = useSetLocale();
  useInitializeLocale();
  const settings = useLocation({
    select: ({ pathname }) => /^\/console\/workspaces\/[^/]+\/settings\/?$/.test(pathname),
  });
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
              {!settings && (
                <LanguageFooter
                  label={language({}, { locale })}
                  value={locale}
                  options={options}
                  onChange={(value) => {
                    if (isLocale(value)) setLocale(value);
                  }}
                />
              )}
            </>
          )}
        </DesktopSessionProvider>
        <Scripts />
      </body>
    </html>
  );
}
