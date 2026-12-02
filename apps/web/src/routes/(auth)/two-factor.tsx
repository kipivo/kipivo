import { createFileRoute } from "@tanstack/react-router";
import { continuation } from "../../features/auth/auth-navigation";
import { TwoFactorPage } from "../../features/auth/two-factor-form";

export const Route = createFileRoute("/(auth)/two-factor")({
  validateSearch: continuation,
  component: () => <TwoFactorPage search={Route.useSearch()} />,
});
