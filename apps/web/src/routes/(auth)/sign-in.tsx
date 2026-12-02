import { invitationToken } from "@kipivo/protocol";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { z } from "zod";
import { useBrowserSession } from "../../features/auth/auth";
import { BrowserSignIn } from "../../features/auth/browser-sign-in";

export const Route = createFileRoute("/(auth)/sign-in")({
  headers: () => ({ "Referrer-Policy": "no-referrer" }),
  head: () => ({ meta: [{ name: "referrer", content: "no-referrer" }] }),
  validateSearch: z.object({
    returnTo: z.literal("device").optional().catch(undefined),
    invite: invitationToken.optional().catch(undefined),
    backup: z.uuid().optional().catch(undefined),
  }),
  component: SignIn,
});

function SignIn() {
  const { returnTo, backup, invite } = Route.useSearch();
  const signedIn = useBrowserSession() === "signed-in";
  useEffect(() => {
    if (!signedIn) return;
    if (invite) window.location.replace("/invitations/" + invite);
    else if (backup) window.location.replace("/api/workspace-exports/" + backup + "/approve");
    else if (returnTo === "device") window.location.replace("/device");
  }, [signedIn, returnTo, backup, invite]);
  if (!signedIn) return <BrowserSignIn />;
  return returnTo === "device" || backup || invite ? null : <Navigate to="/console" replace />;
}
