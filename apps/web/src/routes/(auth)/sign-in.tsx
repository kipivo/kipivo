import { createFileRoute, Navigate } from "@tanstack/react-router";
import { z } from "zod";
import { BrowserSignIn, useBrowserSession } from "../../auth";

export const Route = createFileRoute("/(auth)/sign-in")({
  validateSearch: z.object({}),
  component: SignIn,
});

function SignIn() {
  return useBrowserSession() === "signed-in" ? <Navigate to="/" replace /> : <BrowserSignIn />;
}
