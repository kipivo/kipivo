import {
  LocaleProvider,
  localeForLanguageTag,
  useLocale,
  useSetLocale,
  type Locale,
} from "@kipivo/i18n";
import { language, publicNotFound, publicSkip } from "@kipivo/i18n/messages";
import { isLocale } from "@kipivo/i18n/runtime";
import { Notice } from "@kipivo/blocks";
import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { DesktopUpdate } from "../desktop-update";
import { DesktopSessionProvider, DesktopTitlebar } from "../session";
import appCss from "../app.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "light dark" },
      { title: "Kipivo Desktop" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  component: Outlet,
  shellComponent: RootDocument,
  notFoundComponent: NotFound,
});

function NotFound() {
  const locale = useLocale();
  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-7xl px-4 py-6 sm:px-8 sm:py-8">
      <Notice>{publicNotFound({}, { locale })}</Notice>
    </main>
  );
}

const storageKey = "kipivo.locale";

function saveLocale(locale: Locale) {
  try {
    localStorage.setItem(storageKey, locale);
  } catch {
    // The language remains available in memory if this WebView disables storage.
  }
}

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <LocaleProvider onLocaleChange={saveLocale}>
      <LocalizedDocument>{children}</LocalizedDocument>
    </LocaleProvider>
  );
}

function LocalizedDocument({ children }: { children: ReactNode }) {
  const locale = useLocale();
  const setLocale = useSetLocale();
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(storageKey);
    } catch {
      // Use the system language when the preference cannot be read.
    }
    setLocale(isLocale(saved) ? saved : localeForLanguageTag(navigator.language));
  }, [setLocale]);
  return (
    <html lang={locale}>
      <head>
        <HeadContent />
      </head>
      <body>
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:z-30 focus:bg-panel focus:p-3"
        >
          {publicSkip({}, { locale })}
        </a>
        <DesktopSessionProvider>
          <DesktopTitlebar />
          <DesktopUpdate />
          {children}
          <footer className="mx-auto flex max-w-7xl justify-end px-6 py-3">
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              {language({}, { locale })}
              <select
                className="rounded-control border border-line bg-panel px-2 py-1 text-foreground"
                value={locale}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  if (isLocale(value)) setLocale(value);
                }}
              >
                <option value="en" lang="en">
                  English
                </option>
                <option value="zh" lang="zh">
                  简体中文
                </option>
              </select>
            </label>
          </footer>
        </DesktopSessionProvider>
        <Scripts />
      </body>
    </html>
  );
}
