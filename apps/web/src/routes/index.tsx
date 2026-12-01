import { useLocale } from "@kipivo/i18n";
import { PublicSite } from "../public-site";
import { loadPublicSettings } from "../public-seo";
import { createFileRoute, Navigate, redirect } from "@tanstack/react-router";
import { AppShell } from "../app-shell";
import { useBrowserSession } from "../auth";
import { BrowserSignInFields } from "../browser-sign-in";
import { preflightSession } from "../session-preflight";

export const Route = createFileRoute("/")({
  loader: async () => {
    if (!import.meta.env.SSR) return;
    const session = (await preflightSession({ data: false }))?.session;
    if (session === "signed-in")
      throw redirect({ to: "/console", headers: { "cache-control": "no-store" } });
    return { session, ...(await loadPublicSettings()) };
  },
  component: Home,
});

function Home() {
  return (
    <AppShell initialSession={Route.useLoaderData()?.session}>
      <HomeContent />
    </AppShell>
  );
}

function HomeContent() {
  const locale = useLocale();
  const settings = Route.useLoaderData();
  if (useBrowserSession() === "signed-in") return <Navigate to="/console" replace />;
  return (
    <PublicSite
      locale={locale}
      origin={settings?.origin}
      docsOrigin={settings?.docsOrigin}
      androidApkUrl={settings?.androidApkUrl}
      signIn={<BrowserSignInFields />}
    />
  );
}
