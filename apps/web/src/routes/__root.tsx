import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { resolveLocale } from "@kipivo/i18n/server";
import {
  useLocale,
  useTranslations,
  LanguageSelect,
  LocaleProvider,
  getClientLocale,
} from "@kipivo/i18n/web";
import { AUTH_ROUTES, type AuthSession } from "@kipivo/auth";
import { createAuthClient } from "@kipivo/auth/client";
import { apiContract } from "@kipivo/contract/api";
import { Badge, Button, Input, VoidmixProvider } from "@kipivo/ui/web";
import { createRootRoute, HeadContent, Link, Outlet, Scripts } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import appCss from "../app.css?url";

void apiContract;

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
  component: RootLayout,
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

function RootLayout() {
  const { locale } = useLocale();
  return (
    <VoidmixProvider locale={locale}>
      <SiteLayout />
    </VoidmixProvider>
  );
}

function SiteLayout() {
  const t = useTranslations();
  const authClient = useMemo(() => createAuthClient({ apiBaseUrl: "" }), []);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [subscribedEmail, setSubscribedEmail] = useState<string | null>(null);

  const loadSession = useCallback(() => {
    void authClient
      .getSession()
      .then((next) => setSession(next))
      .catch(() => setSession(null));
  }, [authClient]);

  useEffect(() => {
    loadSession();
    const onChanged = () => loadSession();
    window.addEventListener("kipivo:auth-changed", onChanged);
    return () => {
      window.removeEventListener("kipivo:auth-changed", onChanged);
    };
  }, [loadSession]);

  async function handleSignOut() {
    await authClient.signOut().catch(() => {});
    setSession(null);
    window.dispatchEvent(new Event("kipivo:auth-changed"));
  }

  return (
    <div className="flex min-h-screen flex-col">
      <title>{t("site.title")}</title>
      <header className="sticky top-0 z-20 flex flex-wrap gap-2 items-center justify-between border-b border-border bg-background/90 px-4 py-3 sm:px-6 backdrop-blur">
        <div className="flex flex-1 items-center gap-3">
          <Link to="/" className="text-base font-bold tracking-tight text-foreground no-underline">
            Kipivo
          </Link>
          <Badge tone="info" dot>
            {t("site.badge")}
          </Badge>
        </div>
        <div className="sm:order-last sm:ml-2">
          <LanguageSelect />
        </div>
        <nav className="flex w-full flex-wrap items-center justify-between gap-0.5 text-xs font-medium sm:w-auto sm:gap-1.5 sm:text-sm">
          <Link
            to="/"
            className="rounded-md px-1.5 sm:px-3 py-1.5 text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground"
          >
            {t("site.overview")}
          </Link>
          <Link
            to="/download"
            className="rounded-md px-1.5 sm:px-3 py-1.5 text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground"
          >
            {t("site.download")}
          </Link>
          <Link
            to="/devices"
            className="rounded-md px-1.5 sm:px-3 py-1.5 text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground"
          >
            {t("site.devices")}
          </Link>
          {session ? (
            <div className="flex items-center gap-2 pl-2">
              <Badge tone="success" dot className="max-w-40 truncate">
                {session.user.email}
              </Badge>
              <Button variant="ghost" size="sm" onClick={() => void handleSignOut()}>
                {t("common.signOut")}
              </Button>
            </div>
          ) : (
            <>
              <Link
                to={AUTH_ROUTES.signIn}
                className="rounded-md px-1.5 sm:px-3 py-1.5 text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground"
              >
                {t("common.signIn")}
              </Link>
              <Link
                to={AUTH_ROUTES.signUp}
                className="rounded-md bg-primary px-2 sm:px-3 py-1.5 text-primary-foreground no-underline transition-opacity hover:opacity-90"
              >
                {t("common.signUp")}
              </Link>
            </>
          )}
        </nav>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
        <Outlet />
      </main>

      <footer className="border-t border-border text-xs text-muted-foreground">
        <div className="mx-auto grid max-w-5xl grid-cols-2 gap-6 px-6 py-8 sm:grid-cols-[2fr_1fr_1fr]">
          <div className="col-span-2 space-y-3 sm:col-span-1">
            <strong className="text-base text-foreground">Kipivo</strong>
            <p>{t("site.tagline")}</p>
            <Badge tone="success" dot>
              {t("site.live")}
            </Badge>
          </div>
          {[
            {
              heading: t("site.product"),
              links: [
                { label: t("site.overview"), href: "/" },
                { label: t("site.download"), href: "/download" },
                { label: t("site.devices"), href: "/devices" },
              ],
            },
            {
              heading: t("site.account"),
              links: [
                { label: t("common.signIn"), href: AUTH_ROUTES.signIn },
                { label: t("common.signUp"), href: AUTH_ROUTES.signUp },
                { label: t("site.reset"), href: "/forgot-password" },
              ],
            },
          ].map((column) => (
            <div className="grid content-start gap-2" key={column.heading}>
              <h3 className="font-semibold text-foreground">{column.heading}</h3>
              {column.links.map((link) => (
                <a className="hover:text-foreground" key={link.href} href={link.href}>
                  {link.label}
                </a>
              ))}
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-muted/25 px-6 py-4">
          <span>© 2026 Kipivo</span>
          {subscribedEmail ? (
            <p role="status">{t("site.subscribed", { email: subscribedEmail })}</p>
          ) : (
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                setSubscribedEmail(String(new FormData(event.currentTarget).get("email")).trim());
              }}
            >
              <Input
                type="email"
                name="email"
                required
                placeholder={t("site.subscribe")}
                aria-label={t("site.subscribe")}
              />
              <Button type="submit" size="sm">
                {t("site.submit")}
              </Button>
            </form>
          )}
        </div>
      </footer>
    </div>
  );
}
