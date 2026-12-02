import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { PasswordReset } from "../../features/auth/password-reset";

export const Route = createFileRoute("/(auth)/reset-password")({
  validateSearch: z.object({ token: z.string().min(1).max(256).optional().catch(undefined) }),
  head: () => ({ meta: [{ name: "referrer", content: "no-referrer" }] }),
  headers: () => ({ "Referrer-Policy": "no-referrer" }),
  component: Page,
});

function Page() {
  return <PasswordReset mode="reset" token={Route.useSearch().token} />;
}
