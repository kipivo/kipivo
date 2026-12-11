import { createFileRoute } from "@tanstack/react-router";
import { AuthForm } from "../components/auth-form";

export const Route = createFileRoute("/desktop-sign-in")({
  component: () => <AuthForm mode="sign-in" nativeSurface="desktop" />,
});
