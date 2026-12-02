import { consoleSearch } from "@kipivo/blocks/console-paths";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { DesktopSignIn, useDesktopSession } from "../../features/desktop/session";

export const Route = createFileRoute("/(auth)/sign-in")({
  validateSearch: consoleSearch,
  component: SignIn,
});

function SignIn() {
  return useDesktopSession().host ? <Navigate to="/console" replace /> : <DesktopSignIn />;
}
