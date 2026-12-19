import { ThemePicker, ThemeProvider } from "@kipivo/ui";
import { createRootRoute, HeadContent, Link, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import styles from "../styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Kipivo account" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: styles },
    ],
  }),
  shellComponent: Document,
  notFoundComponent: () => (
    <div className="text-center">
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <Link className="mt-4 inline-block underline underline-offset-4" to="/">
        Return to Kipivo
      </Link>
    </div>
  ),
});

function Document({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <ThemeProvider attribute="data-theme" storageKey="kipivo.theme" defaultTheme="system">
          <div className="flex min-h-dvh flex-col">
            <header className="flex justify-end px-5 pt-5 sm:px-8 sm:pt-7">
              <ThemePicker />
            </header>
            <main className="grid flex-1 place-items-center px-6 pt-5 pb-10 sm:pb-24">
              {children}
            </main>
          </div>
        </ThemeProvider>
        <Scripts />
      </body>
    </html>
  );
}
