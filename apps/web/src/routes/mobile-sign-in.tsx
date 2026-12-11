import { createFileRoute } from "@tanstack/react-router";
import { AuthForm } from "../components/auth-form";

export const Route = createFileRoute("/mobile-sign-in")({
  component: () => <AuthForm mode="sign-in" nativeSurface="mobile" />,
});
