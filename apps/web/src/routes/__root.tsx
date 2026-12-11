import { AUTH_ROUTES } from "@kipivo/auth";
import { apiContract } from "@kipivo/contract/api";
import { tokens } from "@kipivo/ui/tokens";
import { Badge, Button } from "@kipivo/ui/web";
import { createRootRoute, HeadContent, Link, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";

void apiContract;

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "dark" },
      { title: "Kipivo — Local-first Agent Development Environment" },
    ],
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
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          background: tokens.color.bgCanvas,
          color: tokens.color.textPrimary,
          fontFamily: tokens.font.sans,
        }}
      >
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootLayout() {
  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "16px 32px",
          borderBottom: `1px solid ${tokens.color.borderSubtle}`,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <Link
            to="/"
            style={{
              color: tokens.color.textPrimary,
              textDecoration: "none",
              fontWeight: 700,
              fontSize: "16px",
            }}
          >
            Kipivo
          </Link>
          <Badge tone="accent">Local-first · SSR</Badge>
        </div>
        <nav style={{ display: "flex", gap: "10px", alignItems: "center" }}>
          <Link to="/" style={{ textDecoration: "none" }}>
            <Button variant="ghost">Overview</Button>
          </Link>
          <Link to="/devices" style={{ textDecoration: "none" }}>
            <Button variant="ghost">Devices</Button>
          </Link>
          <Link to={AUTH_ROUTES.signIn} style={{ textDecoration: "none" }}>
            <Button variant="ghost">Sign In</Button>
          </Link>
          <Link to={AUTH_ROUTES.signUp} style={{ textDecoration: "none" }}>
            <Button variant="primary">Create Account</Button>
          </Link>
        </nav>
      </header>
      <main style={{ maxWidth: "960px", width: "100%", margin: "0 auto", padding: "48px 24px" }}>
        <Outlet />
      </main>
    </div>
  );
}
