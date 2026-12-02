import { createFileRoute } from "@tanstack/react-router";
import { OAuthConsent } from "../../../features/auth/oauth-consent";

export const Route = createFileRoute("/(auth)/oauth/consent")({
  component: OAuthConsent,
});
