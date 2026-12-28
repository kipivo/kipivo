import { createFileRoute } from "@tanstack/react-router";
import { Account } from "../../features/account/account.js";

export const Route = createFileRoute("/(auth)/login")({
  validateSearch: ({
    error,
    verified,
    warning,
  }): { error?: string; verified?: boolean; warning?: "signOutLocalOnly" } => ({
    ...(typeof error === "string" && error ? { error } : {}),
    ...(verified === "1" || verified === 1 || verified === true ? { verified: true } : {}),
    ...(warning === "signOutLocalOnly" ? { warning } : {}),
  }),
  headers: () => ({
    "Content-Security-Policy": "frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
  }),
  component: LoginPage,
});

function LoginPage() {
  const { error, verified, warning } = Route.useSearch();
  return <Account callbackError={error} verified={verified} warning={warning} />;
}
