import { createTransport } from "@kipivo/client";
import { getServerEnv } from "../../env.server";

export async function acceptInvitation(token: string, cookie: string, origin: string | undefined) {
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
}
