import { useLocale } from "@kipivo/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "../app-shell";
import { useBrowserSession } from "../auth";
import { BrowserSignInFields } from "../browser-sign-in";
import { loadPublicSettings } from "../public-seo";
import { PublicSite } from "../public-site";
import { preflightSession } from "../session-preflight";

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
