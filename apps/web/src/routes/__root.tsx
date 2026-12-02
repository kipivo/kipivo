import { LocaleProvider, useLocale } from "@kipivo/i18n";
import { publicNotFound } from "@kipivo/i18n/messages";
import { NotFoundNotice } from "@kipivo/ui";
import { createRootRoute, Outlet } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { WebDocument } from "../layouts/document";
import { WebLanguageFooter } from "../components/language-footer";
import { requestLocale, saveLocale } from "../locale";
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
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
    ],
  }),
  component: Outlet,
  shellComponent: RootDocument,
  notFoundComponent: NotFound,
});

function RootDocument({ children }: { children: ReactNode }) {
  const initialLocale = Route.useLoaderData();
  return (
    <LocaleProvider initialLocale={initialLocale} onLocaleChange={saveLocale}>
      <WebDocument>{children}</WebDocument>
    </LocaleProvider>
  );
}

function NotFound() {
  const locale = useLocale();
  return (
    <>
      <NotFoundNotice message={publicNotFound({}, { locale })} />
      <WebLanguageFooter />
    </>
  );
}
