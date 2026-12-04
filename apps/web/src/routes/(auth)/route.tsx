import { createFileRoute, Outlet } from "@tanstack/react-router";
import { authHeaders } from "../../features/auth/auth-navigation";
import { AppShell } from "../../layouts/app-shell";
import { AuthLayout } from "../../layouts/auth-layout";

export const Route = createFileRoute("/(auth)")({
  headers: () => authHeaders,
  head: () => ({
    meta: [
      { name: "robots", content: "noindex, nofollow" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: AuthRouteLayout,
});

function AuthRouteLayout() {
  return (
    <AppShell hideLanguageFooter>
      <AuthLayout>
        <Outlet />
      </AuthLayout>
    </AppShell>
  );
}
