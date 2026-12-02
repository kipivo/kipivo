import { createFileRoute } from "@tanstack/react-router";
import { useBrowserSession } from "../../features/auth/auth";
import { continuation } from "../../features/auth/auth-navigation";
import { BrowserAuth, SignedInRedirect } from "../../features/auth/browser-auth";

export const Route = createFileRoute("/(auth)/sign-up")({
  validateSearch: continuation,
  component: Page,
});

function Page() {
  const search = Route.useSearch();
  return useBrowserSession() === "signed-in" ? (
    <SignedInRedirect search={search} />
  ) : (
    <BrowserAuth mode="sign-up" search={search} />
  );
}
