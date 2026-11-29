import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";

export const preflightSession = createServerFn({ method: "GET" }).handler(async () => {
  setResponseHeader("Cache-Control", "no-store");
  const raw = getRequestHeader("cookie");
  const cookie = raw
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => /^(?:__Secure-)?better-auth\.session_token=/.test(part));
  if (!cookie) return "signed-out" as const;
  const target = process.env.KIPIVO_WEB_API_TARGET ?? "http://127.0.0.1:3000";
  try {
    const result = await fetch(new URL("/api/auth/get-session", target), {
      headers: { cookie },
      redirect: "manual",
      signal: AbortSignal.timeout(1500),
    });
    if (!result.ok) return;
    return (await result.json())?.user ? ("signed-in" as const) : ("signed-out" as const);
  } catch {
    // A failed preflight falls back to the existing browser session check.
  }
});
