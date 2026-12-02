import { createTransport } from "@kipivo/client";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { getServerEnv } from "../../env.server";

export const preflightSession = createServerFn({ method: "GET" })
  .validator(z.boolean())
  .handler(async ({ data: isHome }) => {
    setResponseHeader("Cache-Control", "no-store");
    const cookie = getRequestHeader("cookie")
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => /^(?:__Secure-)?better-auth\.session_token=/.test(part));
    if (!cookie) return { session: "signed-out" as const };

    const target = getServerEnv().KIPIVO_WEB_API_TARGET;
    const signal = AbortSignal.timeout(1500);
    try {
      const result = await fetch(new URL("/api/auth/get-session", target), {
        headers: { cookie },
        redirect: "manual",
        signal,
      });
      if (!result.ok) return;
      if (!(await result.json())?.user) return { session: "signed-out" as const };
    } catch {
      // If the API is unavailable, the browser can still check the session.
      return;
    }

    const session = "signed-in" as const;
    if (!isHome) return { session };
    try {
      const { rpc } = createTransport({
        baseUrl: target,
        auth: { kind: "cookie" },
        fetch(request, init) {
          const upstream = new Request(request, { ...init, redirect: "error" });
          upstream.headers.set("Cookie", cookie);
          return fetch(upstream);
        },
      });
      const workspaces = await rpc.workspaces.list({}, { signal });
      return {
        session,
        workspaces: workspaces.map(({ id, name, isPersonal }) => ({ id, name, isPersonal })),
      };
    } catch {
      // A signed-in browser can still fetch workspaces via the normal query.
      return { session };
    }
  });
