import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ResetPassword } from "../../features/auth/password-reset";

export const Route = createFileRoute("/(auth)/reset-password")({
  validateSearch: z.object({ token: z.string().min(1).max(256).optional().catch(undefined) }),
  component: () => <ResetPassword token={Route.useSearch().token} />,
});
