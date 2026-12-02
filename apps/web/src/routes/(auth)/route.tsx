import { useLocale } from "@kipivo/i18n";
import { PublicFooter } from "../../features/marketing/public-footer";
import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AppShell } from "../../layouts/app-shell";

export const Route = createFileRoute("/(auth)")({ component: AuthLayout });

function AuthLayout() {
  const locale = useLocale();
  return (
    <AppShell>
      <main id="main" tabIndex={-1}>
        <Outlet />
      </main>
      <div className="mx-auto w-full max-w-6xl px-6 md:px-12">
        <PublicFooter locale={locale} />
      </div>
    </AppShell>
  );
}
