import { createFileRoute } from "@tanstack/react-router";
import { AuthView } from "../../../features/auth";

export const Route = createFileRoute("/(app)/_layout/login")({
  component: AuthView,
});
