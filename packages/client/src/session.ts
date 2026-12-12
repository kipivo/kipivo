export function sessionValid(expiresAt: string, now = Date.now()): boolean {
  return typeof expiresAt === "string" && Date.parse(expiresAt) > now;
}

// Null and 401 mean signed out. A transport failure cannot grant extra offline time.
export async function refreshLocalSession<
  T extends { expiresAt: string; user: { id: string }; accessToken?: string },
>(
  current: T,
  apiUrl: string,
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<T | null> {
  if (!sessionValid(current.expiresAt, now())) return null;
  try {
    const res = await fetchImpl(apiUrl + "/api/auth/session", {
      credentials: current.accessToken ? "omit" : "include",
      redirect: "error",
      signal: AbortSignal.timeout(2000),
      headers: current.accessToken ? { authorization: "Bearer " + current.accessToken } : {},
    });
    if (res.status === 401) return null;
    if (res.ok) {
      const session = (await res.json()) as { user?: { id?: string }; expiresAt?: string } | null;
      if (session === null) return null;
      if (
        !session.user?.id ||
        typeof session.expiresAt !== "string" ||
        !Number.isFinite(Date.parse(session.expiresAt))
      )
        throw new Error("Invalid session response");
      if (session.user.id !== current.user.id || !sessionValid(session.expiresAt, now()))
        return null;
      return { ...current, expiresAt: session.expiresAt };
    }
  } catch {
    /* Keep only the last confirmed expiry when offline. */
  }
  return sessionValid(current.expiresAt, now()) ? current : null;
}
