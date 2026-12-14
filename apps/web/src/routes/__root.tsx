import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { loadRequestLocale } from "@kipivo/i18n/server";
import {
  useLocale,
  useTranslations,
  useLanguageSelect,
  LocaleProvider,
  getClientLocale,
} from "@kipivo/i18n/web";
import { AUTH_ROUTES } from "@kipivo/auth";
import { AccountProvider, useAccount } from "../stores/account-provider";
import { useStore } from "zustand";
import { apiContract } from "@kipivo/contract/api";
import {
  AppDocument,
  AppThemeRoot,
  Avatar,
  Badge,
  BrandMark,
  Button,
  Select,
  ThemeToggle,
  VoidmixProvider,
  documentHead,
} from "@kipivo/ui/web";
import {
  createRootRoute,
  HeadContent,
  Link,
  Outlet,
  Scripts,
  useRouterState,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import appCss from "../app.css?url";

void apiContract;

function readThemeCookie(cookieHeader: string | null): "light" | "dark" | "system" | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const [rawName, ...rest] = part.trim().split("=");
    if (rawName !== "kipivo.theme") continue;
    const value = decodeURIComponent(rest.join("="));
    if (value === "light" || value === "dark" || value === "system") return value;
  }
  return undefined;
}

const loadRootContext = createIsomorphicFn()
  .server(() => {
    const request = getRequest();
    const locale = loadRequestLocale(request, setResponseHeader);
    const theme = readThemeCookie(request.headers.get("cookie"));
    return { locale, theme };
  })
  .client(() => ({
    locale: getClientLocale(),
    theme: typeof document !== "undefined" ? readThemeCookie(document.cookie) : undefined,
  }));

export const Route = createRootRoute({
  loader: () => loadRootContext(),
  staleTime: Infinity,
  head: () => documentHead(appCss),
  component: RootLayout,
  shellComponent: RootDocument,
});

function RootDocument({ children }: { children: ReactNode }) {
  const { locale, theme } = Route.useLoaderData();
  return (
    <AppDocument locale={locale} theme={theme} head={<HeadContent />} scripts={<Scripts />}>
      <LocaleProvider locale={locale}>{children}</LocaleProvider>
    </AppDocument>
  );
}

function RootLayout() {
  const { theme } = Route.useLoaderData();
  const { locale } = useLocale();
  return (
    <AppThemeRoot initialTheme={theme}>
      <VoidmixProvider locale={locale}>
        <AccountProvider>
          <SiteLayout />
        </AccountProvider>
      </VoidmixProvider>
    </AppThemeRoot>
  );
}

const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const navLinkClass = `rounded-control px-2.5 py-1.5 text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground ${focusRing}`;
const navActiveClass = "bg-accent text-accent-foreground font-medium";

function SiteLayout() {
  const t = useTranslations();
  const language = useLanguageSelect();
  const account = useAccount();
  const session = useStore(account.store, (s) => s.session);
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  const pageTitle = (() => {
    if (pathname === "/download") return t("site.pageTitle", { page: t("site.download") });
    if (pathname === "/devices") return t("site.pageTitle", { page: t("site.devices") });
    if (pathname === AUTH_ROUTES.signIn) return t("site.pageTitle", { page: t("common.signIn") });
    if (pathname === AUTH_ROUTES.signUp) return t("site.pageTitle", { page: t("common.signUp") });
    if (pathname === "/forgot-password" || pathname === "/reset-password") {
      return t("site.pageTitle", { page: t("site.reset") });
    }
    if (
      pathname === "/oauth/consent" ||
      pathname === "/desktop-sign-in" ||
      pathname === "/mobile-sign-in" ||
      pathname === "/cli-sign-in"
    ) {
      return t("site.pageTitle", { page: t("consent.title") });
    }
    return t("site.title");
  })();

  async function handleSignOut() {
    await account.client.signOut().catch(() => {});
    window.dispatchEvent(new Event("kipivo:auth-changed"));
  }

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <title>{pageTitle}</title>
      <a
        href="#main-content"
        className={`sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-control focus:bg-primary focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-primary-foreground focus:shadow-md ${focusRing}`}
      >
        {t("site.skipToMain")}
      </a>

      <header className="sticky top-0 z-20 border-b border-border bg-background/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <Link
              to="/"
              className={`flex items-center gap-2 rounded-control text-base font-semibold tracking-tight text-foreground no-underline ${focusRing}`}
            >
              <BrandMark />
              <span>Kipivo</span>
            </Link>
            <Badge tone="neutral" size="sm" dot className="hidden sm:inline-flex">
              {t("site.badge")}
            </Badge>
          </div>
          <nav
            aria-label={t("site.mainNav")}
            className="order-last flex w-full flex-wrap items-center gap-1 border-t border-border/60 pt-2 text-xs font-medium sm:order-none sm:w-auto sm:border-t-0 sm:pt-0 sm:text-sm"
          >
            <Link
              to="/"
              activeOptions={{ exact: true }}
              className={navLinkClass}
              activeProps={{ className: navActiveClass }}
            >
              {t("site.overview")}
            </Link>
            <Link
              to="/download"
              className={navLinkClass}
              activeProps={{ className: navActiveClass }}
            >
              {t("site.download")}
            </Link>
            <Link
              to="/devices"
              className={navLinkClass}
              activeProps={{ className: navActiveClass }}
            >
              {t("site.devices")}
            </Link>
          </nav>
          <div className="flex items-center gap-1.5">
            <ThemeToggle
              label={t("common.theme")}
              labels={{
                light: t("common.themeLight"),
                dark: t("common.themeDark"),
                system: t("common.themeSystem"),
              }}
            />
            <div className="flex items-center gap-1">
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="hidden text-muted-foreground sm:block"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z" />
              </svg>
              <Select size="sm" {...language} />
            </div>
            {session ? (
              <div className="ml-1 flex items-center gap-2">
                <span
                  className="hidden items-center gap-1.5 rounded-full border border-border bg-card py-0.5 pr-2.5 pl-1 text-xs text-foreground sm:inline-flex"
                  title={session.user.email}
                >
                  <Avatar
                    name={session.user.name || session.user.email}
                    size={20}
                    status="online"
                  />
                  <span className="max-w-36 truncate">{session.user.email}</span>
                </span>
                <Button variant="ghost" size="sm" onClick={() => void handleSignOut()}>
                  {t("common.signOut")}
                </Button>
              </div>
            ) : (
              <div className="ml-1 flex items-center gap-1.5 text-xs font-medium sm:text-sm">
                <Link to={AUTH_ROUTES.signIn} className={navLinkClass}>
                  {t("common.signIn")}
                </Link>
                <Link
                  to={AUTH_ROUTES.signUp}
                  className={`rounded-control bg-primary px-3 py-1.5 text-primary-foreground no-underline shadow-xs transition-opacity hover:opacity-90 ${focusRing}`}
                >
                  {t("common.signUp")}
                </Link>
              </div>
            )}
          </div>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 outline-none sm:px-6 sm:py-12"
      >
        <Outlet />
      </main>

      <footer className="border-t border-border bg-sidebar/65 text-xs text-muted-foreground">
        <div className="mx-auto grid max-w-5xl grid-cols-2 gap-6 px-4 py-10 sm:grid-cols-[2fr_1fr_1fr] sm:px-6">
          <div className="col-span-2 space-y-3 sm:col-span-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <BrandMark className="size-4" />
              <span>Kipivo</span>
            </div>
            <p className="max-w-xs leading-relaxed">{t("site.tagline")}</p>
            <Badge tone="success" dot>
              {t("site.live")}
            </Badge>
          </div>
          {[
            {
              heading: t("site.product"),
              links: [
                { label: t("site.overview"), href: "/" as const },
                { label: t("site.download"), href: "/download" as const },
                { label: t("site.devices"), href: "/devices" as const },
              ],
            },
            {
              heading: t("site.account"),
              links: [
                { label: t("common.signIn"), href: AUTH_ROUTES.signIn },
                { label: t("common.signUp"), href: AUTH_ROUTES.signUp },
                { label: t("site.reset"), href: "/forgot-password" as const },
              ],
            },
          ].map((column) => (
            <div className="grid content-start gap-2.5" key={column.heading}>
              <h2 className="text-xs font-semibold text-foreground">{column.heading}</h2>
              {column.links.map((link) => (
                <Link
                  className={`w-fit rounded-control transition-colors hover:text-foreground ${focusRing}`}
                  key={link.href}
                  to={link.href}
                >
                  {link.label}
                </Link>
              ))}
            </div>
          ))}
        </div>
        <div className="border-t border-border bg-muted/35">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
            <span>© {new Date().getFullYear()} Kipivo</span>
            <span>{t("site.badge")}</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
