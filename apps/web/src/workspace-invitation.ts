import { createTransport } from "@kipivo/client";
import { invitationToken } from "@kipivo/protocol";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { getServerEnv } from "./env.server";

export const acceptWorkspaceInvitation = createServerFn({ method: "POST" })
  .validator(invitationToken)
  .handler(async ({ data: token }) => {
    setResponseHeader("Cache-Control", "no-store");
    const cookie = getRequestHeader("cookie");
    if (!cookie) throw new Error("Session required");

    const origin = getRequestHeader("origin");
    const { rpc } = createTransport({
      baseUrl: getServerEnv().KIPIVO_WEB_API_TARGET,
      auth: { kind: "cookie" },
      fetch(request, init) {
        const upstream = new Request(request, { ...init, redirect: "error" });
        upstream.headers.set("Cookie", cookie);
        if (origin) upstream.headers.set("Origin", origin);
        return fetch(upstream);
      },
    });
    const { id } = await rpc.workspaces.acceptInvitation({ token });
    return { id };
  });
