import { workbenchSearch } from "@kipivo/blocks";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { DesktopSignIn, useDesktopSession } from "../../session";

export const Route = createFileRoute("/(auth)/sign-in")({
  validateSearch: workbenchSearch,
  component: SignIn,
});

function SignIn() {
  return useDesktopSession().host ? <Navigate to="/" replace /> : <DesktopSignIn />;
}
