import { useLocale } from "@kipivo/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { BrowserSessionProvider, useBrowserSession } from "../features/auth/auth";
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
    <BrowserSessionProvider initialSession={Route.useLoaderData()?.session}>
      <HomeContent />
    </BrowserSessionProvider>
  );
}

function HomeContent() {
  const { locale, setLocale } = useLocale();
  const settings = Route.useLoaderData();
  const signedIn = useBrowserSession() === "signed-in";
  return (
    <PublicSite
      locale={locale}
      onLocaleChange={setLocale}
      signedIn={signedIn}
      origin={settings?.origin}
      docsOrigin={settings?.docsOrigin}
      androidApkUrl={settings?.androidApkUrl}
    />
  );
}
