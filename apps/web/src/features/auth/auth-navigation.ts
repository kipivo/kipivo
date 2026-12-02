import { invitationToken } from "@kipivo/protocol";
import { z } from "zod";

// Limit continuation to authenticated flows on this site, including existing device links.
function isReturnTarget(value: string) {
  if (value === "device") return true;
  const [path] = value.split(/[?#]/, 1);
  if (!path || !/^\/[a-zA-Z0-9/_-]*$/.test(path)) return false;
  return (
    path === "/console" ||
    path.startsWith("/console/") ||
    ["/device", "/desktop-sign-in", "/mobile-sign-in", "/oauth/consent"].includes(path)
  );
}

export const continuation = z.object({
  returnTo: z.string().refine(isReturnTarget).optional().catch(undefined),
  invite: invitationToken.optional().catch(undefined),
  backup: z.uuid().optional().catch(undefined),
});

export type AuthContinuation = z.infer<typeof continuation>;

export function authHref(
  path: "/sign-in" | "/sign-up" | "/two-factor" | "/forgot-password",
  { returnTo, invite, backup }: AuthContinuation,
) {
  const params = new URLSearchParams();
  if (returnTo) params.set("returnTo", returnTo);
  if (invite) params.set("invite", invite);
  if (backup) params.set("backup", backup);
  return params.size ? `${path}?${params}` : path;
}

export function afterSignIn({ returnTo, invite, backup }: AuthContinuation) {
  if (invite) return `/invitations/${invite}`;
  if (backup) return `/api/workspace-exports/${backup}/approve`;
  if (returnTo === "device") return "/device";
  return returnTo ?? "/console";
}

export const authHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
