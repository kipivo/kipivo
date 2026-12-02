import { createFileRoute } from "@tanstack/react-router";
import { continuation } from "../../features/auth/auth-navigation";
import { ForgotPassword } from "../../features/auth/password-reset";

export const Route = createFileRoute("/(auth)/forgot-password")({
  validateSearch: continuation,
  component: () => <ForgotPassword search={Route.useSearch()} />,
});
