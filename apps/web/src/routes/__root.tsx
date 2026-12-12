import { AUTH_ROUTES, type AuthSession } from "@kipivo/auth";
import { createAuthClient } from "@kipivo/auth/client";
import { apiContract } from "@kipivo/contract/api";
import { Badge, Button, SiteFooter } from "@kipivo/ui/web";
import { createRootRoute, HeadContent, Link, Outlet, Scripts } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import appCss from "../app.css?url";

void apiContract;

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "light dark" },
      { title: "Kipivo — Local-first Agent Development Environment" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  component: RootLayout,
  shellComponent: RootDocument,
});

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body className="min-h-screen bg-background text-foreground antialiased">
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootLayout() {
  const authClient = useMemo(() => createAuthClient({ apiBaseUrl: "" }), []);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [subscribeNotice, setSubscribeNotice] = useState<string | null>(null);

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
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-border bg-background/90 px-6 py-3 backdrop-blur">
        <div className="flex items-center gap-3">
          <Link to="/" className="text-base font-bold tracking-tight text-foreground no-underline">
            Kipivo
          </Link>
          <Badge tone="info" dot>
            Local-first · Canary
          </Badge>
        </div>
        <nav className="flex items-center gap-1.5 text-sm font-medium">
          <Link
            to="/"
            className="rounded-md px-3 py-1.5 text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground"
          >
            Overview
          </Link>
          <Link
            to="/download"
            className="rounded-md px-3 py-1.5 text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground"
          >
            Download
          </Link>
          <Link
            to="/devices"
            className="rounded-md px-3 py-1.5 text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground"
          >
            Devices
          </Link>
          {session ? (
            <div className="flex items-center gap-2 pl-2">
              <Badge tone="success" dot>
                {session.user.email}
              </Badge>
              <Button variant="ghost" size="sm" onClick={() => void handleSignOut()}>
                Sign Out
              </Button>
            </div>
          ) : (
            <>
              <Link
                to={AUTH_ROUTES.signIn}
                className="rounded-md px-3 py-1.5 text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground"
              >
                Sign In
              </Link>
              <Link
                to={AUTH_ROUTES.signUp}
                className="rounded-md bg-primary px-3 py-1.5 text-primary-foreground no-underline transition-opacity hover:opacity-90"
              >
                Create Account
              </Link>
            </>
          )}
        </nav>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-10">
        <Outlet />
      </main>

      {subscribeNotice && (
        <div className="mx-auto mb-3 max-w-5xl px-6 text-center text-xs text-emerald-600">
          {subscribeNotice}
        </div>
      )}

      <SiteFooter
        brand="Kipivo"
        tagline="Local-first Agent Development Environment — zero cloud source storage."
        statusLabel="Canary Live · kipivo.com"
        copyright="© 2026 Kipivo"
        onSubscribe={(email) => {
          const clean = email.trim();
          if (clean) {
            setSubscribeNotice(`Subscribed ${clean} to Kipivo release notes.`);
          }
        }}
        columns={[
          {
            heading: "Product",
            links: [
              { label: "Overview", href: "/" },
              { label: "Download", href: "/download" },
              { label: "Devices", href: "/devices" },
            ],
          },
          {
            heading: "Account",
            links: [
              { label: "Sign In", href: AUTH_ROUTES.signIn },
              { label: "Create Account", href: AUTH_ROUTES.signUp },
              { label: "Reset Password", href: "/forgot-password" },
            ],
          },
        ]}
      />
    </div>
  );
}
