import { LocaleProvider, useLocale, usePreferences, useTranslations } from "@kipivo/i18n/web";
import { ThemeProvider, VoidmixProvider } from "@kipivo/ui";
import { UpdateNotice } from "@kipivo/ui/update";
import {
  createRootRoute,
  HeadContent,
  Link,
  Scripts,
  useHydrated,
  useRouterState,
} from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import type { ReactNode } from "react";
import { WebPreferences } from "../components/web-preferences.js";
import { readRequestLocale } from "../server/locale.server.js";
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
      { rel: "alternate", type: "text/markdown", href: "/llms.txt", title: "LLMs.txt" },
    ],
  }),
  shellComponent: Root,
  notFoundComponent: NotFound,
});

function NotFound() {
  const hydrated = useHydrated();
  const t = useTranslations("common");
  const preferences = usePreferences();

  return (
    <div className="web-backdrop-glow flex min-h-dvh flex-col bg-canvas text-ink">
      <header className="flex justify-end px-5 pt-5 sm:px-8 sm:pt-7">
        <WebPreferences {...preferences} disabled={!hydrated} />
      </header>
      <main className="grid flex-1 place-items-center px-6 pt-5 pb-10 sm:pb-24">
        <div className="web-card w-full max-w-sm p-8 text-center">
          <h1 className="text-2xl font-semibold tracking-[-0.03em]">{t("notFound")}</h1>
          <Link className="btn-secondary mt-6" to="/">
            {t("returnHome")}
          </Link>
        </div>
      </main>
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
  const { locale, dir } = useLocale();
  const t = useTranslations("common");
  const titleKey = useRouterState({
    select: (state) => {
      if (state.matches.some((match) => match.routeId === "/console")) return "consoleTitle";
      if (state.matches.some((match) => match.routeId === "/(auth)")) return "accountTitle";
      return "title";
    },
  });

  return (
    <html lang={locale} dir={dir} suppressHydrationWarning>
      <head>
        <title>{t(titleKey)}</title>
        <HeadContent />
      </head>
      <body>
        <VoidmixProvider locale={locale} dir={dir}>
          <ThemeProvider attribute="data-theme" storageKey="kipivo.theme" defaultTheme="system">
            {children}
            <UpdateNotice
              message={t("updateAvailable")}
              refresh={t("refreshPage")}
              later={t("remindLater")}
            />
          </ThemeProvider>
        </VoidmixProvider>
        <Scripts />
      </body>
    </html>
  );
}
