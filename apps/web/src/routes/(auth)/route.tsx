import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AppShell } from "../../app-shell";

export const Route = createFileRoute("/(auth)")({ component: AuthLayout });

function AuthLayout() {
  return (
    <AppShell>
      <main id="main" tabIndex={-1}>
        <Outlet />
      </main>
    </AppShell>
  );
}
