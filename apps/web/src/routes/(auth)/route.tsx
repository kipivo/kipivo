import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { AuthPortalShell } from "../../components/auth-portal-shell.js";

export const Route = createFileRoute("/(auth)")({
  component: AuthLayout,
});

function AuthLayout() {
  const isLoginRoute = useRouterState({
    select: (state) => state.matches.some((match) => match.routeId === "/(auth)/login"),
  });

  return (
    <AuthPortalShell showDeviceLink={isLoginRoute}>
      <Outlet />
    </AuthPortalShell>
  );
}
