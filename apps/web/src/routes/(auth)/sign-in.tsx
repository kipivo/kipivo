import { workbenchSearch } from "@kipivo/blocks";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { BrowserSignIn, useBrowserSession } from "../../auth";

export const Route = createFileRoute("/(auth)/sign-in")({
  validateSearch: workbenchSearch,
  component: SignIn,
});

function SignIn() {
  return useBrowserSession() === "signed-in" ? <Navigate to="/" replace /> : <BrowserSignIn />;
}
