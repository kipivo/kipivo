import { createFileRoute } from "@tanstack/react-router";
import { PasswordReset } from "../../features/auth/password-reset";

export const Route = createFileRoute("/(auth)/forgot-password")({
  component: () => <PasswordReset mode="request" />,
});
