import { useLocale, useSetLocale } from "@kipivo/i18n";
import { language, publicSkip } from "@kipivo/i18n/messages";
import { isLocale } from "@kipivo/i18n/runtime";
import { LanguageFooter, SkipLink } from "@kipivo/ui";
import { HeadContent, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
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
  return (
    <html lang={locale}>
      <head>
        <HeadContent />
      </head>
      <body>
        <SkipLink href="#main" label={publicSkip({}, { locale })} />
        <DesktopSessionProvider>
          <DesktopTitlebar />
          <DesktopUpdate />
          {children}
          <LanguageFooter
            label={language({}, { locale })}
            value={locale}
            options={options}
            onChange={(value) => {
              if (isLocale(value)) setLocale(value);
            }}
          />
        </DesktopSessionProvider>
        <Scripts />
      </body>
    </html>
  );
}
