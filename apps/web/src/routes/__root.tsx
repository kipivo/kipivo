import { AUTH_ROUTES } from "@kipivo/auth";
import { apiContract } from "@kipivo/contract/api";
import { Badge, Button, SiteFooter } from "@kipivo/ui/web";
import { createRootRoute, HeadContent, Link, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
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
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-border bg-background/90 px-6 py-3 backdrop-blur">
        <div className="flex items-center gap-3">
          <Link to="/" className="text-base font-bold tracking-tight text-foreground no-underline">
            Kipivo
          </Link>
          <Badge tone="info" dot>
            Local-first · Voidmix UI
          </Badge>
        </div>
        <nav className="flex items-center gap-2">
          <Link to="/" className="no-underline">
            <Button size="sm" variant="ghost">
              Overview
            </Button>
          </Link>
          <Link to="/download" className="no-underline">
            <Button size="sm" variant="ghost">
              Download
            </Button>
          </Link>
          <Link to="/devices" className="no-underline">
            <Button size="sm" variant="ghost">
              Devices
            </Button>
          </Link>
          <Link to={AUTH_ROUTES.signIn} className="no-underline">
            <Button size="sm" variant="ghost">
              Sign In
            </Button>
          </Link>
          <Link to={AUTH_ROUTES.signUp} className="no-underline">
            <Button size="sm" variant="primary">
              Create Account
            </Button>
          </Link>
        </nav>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-10">
        <Outlet />
      </main>

      <SiteFooter
        brand="Kipivo"
        tagline="Local-first Agent Development Environment — zero cloud source storage."
        statusLabel="Canary Baseline"
        copyright="© 2026 Kipivo"
        columns={[
          {
            heading: "Product",
            links: [
              { label: "Overview", href: "/" },
              { label: "Devices", href: "/devices" },
            ],
          },
          {
            heading: "Account",
            links: [
              { label: "Sign In", href: AUTH_ROUTES.signIn },
              { label: "Create Account", href: AUTH_ROUTES.signUp },
            ],
          },
        ]}
      />
    </div>
  );
}
