import { createServerFn } from "@tanstack/react-start";
import {
  getRequestHeader,
  setResponseHeaders,
  setResponseStatus,
} from "@tanstack/react-start/server";
import { getServerEnv } from "../../env.server";

export const checkOpsAccess = createServerFn({ method: "GET" }).handler(async () => {
  setResponseHeaders(new Headers({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }));
  const cookie = getRequestHeader("cookie")
    ?.split(";")
    .map((value) => value.trim())
    .find((value) => /^(?:__Secure-)?better-auth\.session_token=/.test(value));
  if (cookie) {
    const target = getServerEnv().KIPIVO_WEB_API_TARGET;
    try {
      const result = await fetch(new URL("/api/ops/access", target), {
        headers: { cookie },
        signal: AbortSignal.timeout(1500),
        redirect: "error",
      });
      if (result.ok) return true;
    } catch {
      // The internal console stays closed when the control plane cannot verify access.
    }
  }
  setResponseStatus(403);
  return false;
});
