import { tokens } from "@kipivo/ui/tokens";
import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "dark" },
      { title: "Kipivo Desktop Cockpit" },
    ],
  }),
  component: Outlet,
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
