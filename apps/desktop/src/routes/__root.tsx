import { LocaleProvider, getClientLocale, useLocale, useTranslations } from "@kipivo/i18n/desktop";
import { AppDocument, AppThemeRoot, VoidmixProvider, documentHead } from "@kipivo/ui/web";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { loadRequestLocale } from "@kipivo/i18n/server";
import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import appCss from "../app.css?url";

const loadLocale = createIsomorphicFn()
  .server(() => loadRequestLocale(getRequest(), setResponseHeader))
  .client(() => getClientLocale());

export const Route = createRootRoute({
  loader: () => loadLocale(),
  staleTime: Infinity,
  head: () => documentHead(appCss),
  component: DesktopLayout,
  shellComponent: RootDocument,
});

function RootDocument({ children }: { children: ReactNode }) {
  const locale = Route.useLoaderData();
  return (
    <AppDocument locale={locale} head={<HeadContent />} scripts={<Scripts />}>
      <LocaleProvider locale={locale}>{children}</LocaleProvider>
    </AppDocument>
  );
}

function DesktopLayout() {
  const { locale } = useLocale();
  const t = useTranslations();
  return (
    <AppThemeRoot>
      <VoidmixProvider locale={locale} timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone}>
        <title>{t("cockpit.title")}</title>
        <Outlet />
      </VoidmixProvider>
    </AppThemeRoot>
  );
}
