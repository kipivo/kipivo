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
  Input,
  Select,
  ThemeToggle,
  VoidmixProvider,
  documentHead,
} from "@kipivo/ui/web";
import { createRootRoute, HeadContent, Link, Outlet, Scripts } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import appCss from "../app.css?url";

void apiContract;

const loadLocale = createIsomorphicFn()
  .server(() => loadRequestLocale(getRequest(), setResponseHeader))
  .client(() => getClientLocale());

export const Route = createRootRoute({
  loader: () => loadLocale(),
  staleTime: Infinity,
  head: () => documentHead(appCss),
  component: RootLayout,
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

function RootLayout() {
  const { locale } = useLocale();
  return (
    <AppThemeRoot>
      <VoidmixProvider locale={locale}>
        <AccountProvider>
          <SiteLayout />
        </AccountProvider>
      </VoidmixProvider>
    </AppThemeRoot>
  );
}

const navLinkClass =
  "rounded-control px-2.5 py-1.5 text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground";
const navActiveClass = "bg-accent text-accent-foreground font-medium";

function SiteLayout() {
  const t = useTranslations();
  const language = useLanguageSelect();
  const account = useAccount();
  const session = useStore(account.store, (s) => s.session);
  const [subscribedEmail, setSubscribedEmail] = useState<string | null>(null);

  async function handleSignOut() {
    await account.client.signOut().catch(() => {});
    window.dispatchEvent(new Event("kipivo:auth-changed"));
  }

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <title>{t("site.title")}</title>
      <header className="sticky top-0 z-20 border-b border-border bg-background/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <Link
              to="/"
              className="flex items-center gap-2 text-base font-semibold tracking-tight text-foreground no-underline"
            >
              <BrandMark />
              <span>Kipivo</span>
            </Link>
            <Badge tone="neutral" size="sm" dot>
              {t("site.badge")}
            </Badge>
          </div>
          <nav className="order-last flex w-full flex-wrap items-center gap-1 text-xs font-medium sm:order-none sm:w-auto sm:text-sm">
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
            <Select size="sm" {...language} />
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
                  className="rounded-control bg-primary px-3 py-1.5 text-primary-foreground no-underline shadow-xs transition-opacity hover:opacity-90"
                >
                  {t("common.signUp")}
                </Link>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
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
            <Badge tone="success" dot live>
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
            <div className="grid content-start gap-2.5" key={column.heading}>
              <h3 className="font-semibold text-foreground">{column.heading}</h3>
              {column.links.map((link) => (
                <a
                  className="transition-colors hover:text-foreground"
                  key={link.href}
                  href={link.href}
                >
                  {link.label}
                </a>
              ))}
            </div>
          ))}
        </div>
        <div className="border-t border-border bg-muted/35">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
            <span>© 2026 Kipivo</span>
            {subscribedEmail ? (
              <p role="status" className="text-foreground">
                {t("site.subscribed", { email: subscribedEmail })}
              </p>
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
                  className="h-8 w-52 text-xs"
                  placeholder={t("site.subscribe")}
                  aria-label={t("site.subscribe")}
                />
                <Button type="submit" size="sm" variant="secondary">
                  {t("site.submit")}
                </Button>
              </form>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
