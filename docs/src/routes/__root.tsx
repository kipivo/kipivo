import { createRootRoute, HeadContent, Outlet, Scripts, useParams } from "@tanstack/react-router";
import { RootProvider } from "@fumadocs/base-ui/provider/tanstack";
import appCss from "../app.css?url";
import { DocsNotFound } from "../components/not-found";
import { StaticSearchDialog } from "../components/search";
import { i18nUI } from "../lib/i18n";
import { isDocsLocale } from "../lib/site";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Kipivo Docs" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
    ],
  }),
  notFoundComponent: DocsNotFound,
  component: RootDocument,
});

function RootDocument() {
  const params = useParams({ strict: false });
  const rawLang = typeof params.lang === "string" ? params.lang : undefined;
  const lang = isDocsLocale(rawLang) ? rawLang : "en";

  return (
    <html lang={lang} suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body className="flex min-h-dvh flex-col">
        <RootProvider
          i18n={i18nUI.provider(lang)}
          search={{
            SearchDialog: StaticSearchDialog,
          }}
        >
          <Outlet />
        </RootProvider>
        <Scripts />
      </body>
    </html>
  );
}
