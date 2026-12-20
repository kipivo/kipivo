import { LocaleProvider, useLocale, usePreferences, useTranslations } from "@kipivo/i18n/web";
import { Preferences, ThemeProvider, VoidmixProvider } from "@kipivo/ui";
import { createRootRoute, HeadContent, Link, Scripts, useHydrated } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import type { ReactNode } from "react";
import { readRequestLocale } from "../server/locale.server.ts";
import styles from "../styles.css?url";

const loadLocale = createServerFn().handler(() => readRequestLocale());

export const Route = createRootRoute({
  loader: () => loadLocale(),
  staleTime: Infinity,
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: styles },
    ],
  }),
  shellComponent: Root,
  notFoundComponent: NotFound,
});

function NotFound() {
  const t = useTranslations("common");
  return (
    <div className="text-center">
      <h1 className="text-2xl font-semibold">{t("notFound")}</h1>
      <Link className="mt-4 inline-block underline underline-offset-4" to="/">
        {t("returnHome")}
      </Link>
    </div>
  );
}

function Root({ children }: { children: ReactNode }) {
  return (
    <LocaleProvider locale={Route.useLoaderData()}>
      <Document>{children}</Document>
    </LocaleProvider>
  );
}

function Document({ children }: { children: ReactNode }) {
  const hydrated = useHydrated();
  const { locale, dir } = useLocale();
  const t = useTranslations("common");
  const preferences = usePreferences();

  return (
    <html lang={locale} dir={dir} suppressHydrationWarning>
      <head>
        <title>{t("title")}</title>
        <HeadContent />
      </head>
      <body>
        <VoidmixProvider locale={locale} dir={dir}>
          <ThemeProvider attribute="data-theme" storageKey="kipivo.theme" defaultTheme="system">
            <div className="flex min-h-dvh flex-col">
              <header className="flex justify-end px-5 pt-5 sm:px-8 sm:pt-7">
                <Preferences {...preferences} disabled={!hydrated} />
              </header>
              <main className="grid flex-1 place-items-center px-6 pt-5 pb-10 sm:pb-24">
                {children}
              </main>
            </div>
          </ThemeProvider>
        </VoidmixProvider>
        <Scripts />
      </body>
    </html>
  );
}
