import { MotionRoot } from "@kipivo/ui/motion";
import { LocaleProvider, useLocale } from "@kipivo/i18n";
import { publicNotFound } from "@kipivo/i18n/messages";
import { NotFoundNotice } from "@kipivo/ui";
import { createRootRoute, Outlet } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { DesktopDocument } from "../layouts/document";
import { saveLocale } from "../locale";
import appCss from "../app.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "light dark" },
      { title: "Kipivo Desktop" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  component: Outlet,
  shellComponent: RootDocument,
  notFoundComponent: NotFound,
});

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <LocaleProvider onLocaleChange={saveLocale}>
      <DesktopDocument>
        <MotionRoot>{children}</MotionRoot>
      </DesktopDocument>
    </LocaleProvider>
  );
}

function NotFound() {
  const locale = useLocale();
  return <NotFoundNotice message={publicNotFound({}, { locale })} />;
}
