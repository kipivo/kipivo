import { useLocale } from "@kipivo/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "../layouts/app-shell";
import { useBrowserSession } from "../features/auth/auth";
import { BrowserSignInFields } from "../features/auth/browser-sign-in";
import { loadPublicSettings } from "../features/marketing/public-seo";
import { PublicSite } from "../features/marketing/public-site";
import { preflightSession } from "../features/console/session-preflight";

export const Route = createFileRoute("/")({
  loader: async () => {
    if (!import.meta.env.SSR) return;
    const session = (await preflightSession({ data: false }))?.session;
    return { session, ...(await loadPublicSettings()) };
  },
  headers: ({ loaderData }) =>
    loaderData?.session === "signed-in" ? { "cache-control": "no-store" } : undefined,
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
  const signedIn = useBrowserSession() === "signed-in";
  return (
    <PublicSite
      locale={locale}
      signedIn={signedIn}
      origin={settings?.origin}
      docsOrigin={settings?.docsOrigin}
      androidApkUrl={settings?.androidApkUrl}
      signIn={signedIn ? undefined : <BrowserSignInFields redirectTo="/console" />}
    />
  );
}
