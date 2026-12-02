import { useLocale } from "@kipivo/i18n";
import {
  teamActionFailed,
  teamInvitationAccept,
  teamInvitationFailed,
  teamInvitationHint,
  teamInvitationTitle,
} from "@kipivo/i18n/messages";
import { invitationToken } from "@kipivo/protocol";
import { Button, Notice } from "@kipivo/ui";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useState } from "react";
import { AppShell } from "../layouts/app-shell";
import { useBrowserSession } from "../features/auth/auth";
import { AuthHeading, Landing } from "../layouts/landing";
import { acceptWorkspaceInvitation } from "../features/auth/workspace-invitation";

export const Route = createFileRoute("/invitations/$token")({
  head: () => ({ meta: [{ name: "referrer", content: "no-referrer" }] }),
  headers: () => ({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }),
  component: InvitationPage,
});

function InvitationPage() {
  return (
    <AppShell>
      <main id="main" tabIndex={-1}>
        <Invitation />
      </main>
    </AppShell>
  );
}

function Invitation() {
  const { token } = Route.useParams();
  const session = useBrowserSession();
  const { locale, t } = useLocale();
  const [status, setStatus] = useState<"idle" | "pending" | "error">("idle");
  const title = t(teamInvitationTitle);
  const valid = invitationToken.safeParse(token).success;
  if (valid && session === "signed-out")
    return <Navigate to="/sign-in" search={{ invite: token }} replace />;

  async function accept() {
    setStatus("pending");
    try {
      const workspace = await acceptWorkspaceInvitation({ data: token });
      window.location.replace(`/console/workspaces/${workspace.id}`);
    } catch {
      setStatus("error");
    }
  }

  return (
    <Landing locale={locale}>
      <AuthHeading>{title}</AuthHeading>
      {!valid || status === "error" ? (
        <Notice>{t(teamInvitationFailed)}</Notice>
      ) : session === "error" ? (
        <Notice retry={() => window.location.reload()}>{t(teamActionFailed)}</Notice>
      ) : session === "signed-in" ? (
        <>
          <p className="text-sm text-muted-foreground">{t(teamInvitationHint)}</p>
          <Button variant="primary" disabled={status === "pending"} onClick={() => void accept()}>
            {t(teamInvitationAccept)}
          </Button>
        </>
      ) : null}
    </Landing>
  );
}
