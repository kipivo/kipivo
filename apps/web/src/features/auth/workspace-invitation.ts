import { invitationToken } from "@kipivo/protocol";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { acceptInvitation } from "../console/workspace-invitation.server";

export const acceptWorkspaceInvitation = createServerFn({ method: "POST" })
  .validator(invitationToken)
  .handler(async ({ data: token }) => {
    setResponseHeader("Cache-Control", "no-store");
    const cookie = getRequestHeader("cookie");
    if (!cookie) throw new Error("Session required");

    return acceptInvitation(token, cookie, getRequestHeader("origin"));
  });
