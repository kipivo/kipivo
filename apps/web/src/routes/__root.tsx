import { LocaleProvider, useLocale, useSetLocale, type Locale } from "@kipivo/i18n";
import { language, publicNotFound, publicSkip } from "@kipivo/i18n/messages";
import { isLocale } from "@kipivo/i18n/runtime";
import { Notice } from "@kipivo/ui";
import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { BrowserSessionProvider } from "../auth";
import { requestLocale, saveLocale } from "../locale";
import { publicLocale } from "../public-site";
import appCss from "../app.css?url";

export const Route = createRootRoute({
  loader: () => requestLocale(),
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "light dark" },
      { name: "referrer", content: "same-origin" },
      { title: "Kipivo" },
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

function RootDocument({ children }: { children: ReactNode }) {
  const initialLocale = Route.useLoaderData();
  return (
    <LocaleProvider initialLocale={initialLocale} onLocaleChange={saveLocale}>
      <LocalizedDocument>{children}</LocalizedDocument>
    </LocaleProvider>
  );
}

function LocalizedDocument({ children }: { children: ReactNode }) {
  const preference = useLocale();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const inPublicSite = publicLocale(pathname);
  const locale = inPublicSite ?? preference;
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
        <BrowserSessionProvider>{children}</BrowserSessionProvider>
        {!inPublicSite && <LanguageSelect locale={locale} />}
        <Scripts />
      </body>
    </html>
  );
}

function LanguageSelect({ locale }: { locale: Locale }) {
  const setLocale = useSetLocale();
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return (
    <footer className="mx-auto flex max-w-7xl justify-end px-6 py-3">
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        {language({}, { locale })}
        <select
          className="rounded-control border border-line bg-panel px-2 py-1 text-foreground"
          value={locale}
          disabled={!ready}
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
  );
}
