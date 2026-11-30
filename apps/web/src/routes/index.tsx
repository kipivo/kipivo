import { createFileRoute, Navigate, redirect } from "@tanstack/react-router";
import { AppShell } from "../app-shell";
import { useBrowserSession } from "../auth";
import { BrowserSignIn } from "../browser-sign-in";
import { preflightSession } from "../session-preflight";

export const Route = createFileRoute("/")({
  loader: async () => {
    if (!import.meta.env.SSR) return;
    const session = (await preflightSession({ data: false }))?.session;
    if (session === "signed-in")
      throw redirect({ to: "/console", headers: { "cache-control": "no-store" } });
    return session;
  },
  component: Home,
});

function Home() {
  return (
    <AppShell initialSession={Route.useLoaderData()}>
      <HomeContent />
    </AppShell>
  );
}

function HomeContent() {
  if (useBrowserSession() === "signed-in") return <Navigate to="/console" replace />;
  return (
    <main id="main" tabIndex={-1}>
      <BrowserSignIn />
    </main>
  );
}
