import { LocaleProvider, getClientLocale, useLocale, useTranslations } from "@kipivo/i18n/desktop";
import { VoidmixProvider } from "@kipivo/ui/web";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { resolveLocale } from "@kipivo/i18n/server";
import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import appCss from "../app.css?url";

const loadLocale = createIsomorphicFn()
  .server(() => {
    const { locale, vary } = resolveLocale(getRequest());
    if (vary) setResponseHeader("Vary", vary);
    return locale;
  })
  .client(() => getClientLocale());

export const Route = createRootRoute({
  loader: () => loadLocale(),
  staleTime: Infinity,
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "light dark" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  component: DesktopLayout,
  shellComponent: RootDocument,
});

function RootDocument({ children }: { children: ReactNode }) {
  const locale = Route.useLoaderData();
  return (
    <html lang={locale} dir="ltr">
      <head>
        <HeadContent />
      </head>
      <body className="min-h-screen bg-background text-foreground antialiased">
        <LocaleProvider locale={locale}>{children}</LocaleProvider>
        <Scripts />
      </body>
    </html>
  );
}

function DesktopLayout() {
  const { locale } = useLocale();
  const t = useTranslations();
  return (
    <VoidmixProvider locale={locale} timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone}>
      <title>{t("cockpit.title")}</title>
      <Outlet />
    </VoidmixProvider>
  );
}
