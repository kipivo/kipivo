import { passkey } from "@better-auth/passkey";
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import { randomBytes } from "node:crypto";
import { deleteSessionCookie, expireCookie } from "better-auth/cookies";
import { twoFactor } from "better-auth/plugins/two-factor";

export function passkeyPlugin(baseUrl: string) {
  const site = new URL(baseUrl);
  return passkey({
    rpID: site.hostname,
    rpName: "Kipivo",
    origin: site.origin,
    authenticatorSelection: { userVerification: "required" },
  });
}

export function twoFactorPlugin() {
  const plugin = twoFactor({ issuer: "Kipivo", allowPasswordless: true });
  const [credentialHook] = plugin.hooks.after;
  return {
    ...plugin,
    hooks: {
      before: [
        {
          matcher: ({ path }: { path?: string }) =>
            path === "/sign-in/email" || path?.startsWith("/callback/") === true,
          handler: createAuthMiddleware(async (ctx) => {
            // Better Auth also supports trusted-device cookies. Kipivo challenges every login.
            const trust = ctx.context.createAuthCookie("trust_device");
            ctx.headers?.set(
              "cookie",
              (ctx.headers?.get("cookie") ?? "")
                .split(";")
                .filter((entry) => !entry.trimStart().startsWith(trust.name + "="))
                .join(";"),
            );
          }),
        },
        {
          matcher: ({ path }: { path?: string }) =>
            path === "/two-factor/verify-totp" || path === "/two-factor/verify-backup-code",
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.body?.trustDevice) throw new APIError("BAD_REQUEST");
          }),
        },
      ],
      after: [
        credentialHook!,
        {
          matcher: ({ path }: { path?: string }) =>
            path === "/callback/:id" || path === "/sign-in/social",
          handler: createAuthMiddleware(async (ctx) => {
            const interim = ctx.context.newSession;
            if (!interim?.user.twoFactorEnabled) return;
            deleteSessionCookie(ctx, true);
            await ctx.context.internalAdapter.deleteSession(interim.session.token);
            ctx.context.setNewSession(null);
            const maxAge = 600;
            const identifier = "2fa-" + randomBytes(24).toString("base64url");
            const expiresAt = new Date(Date.now() + maxAge * 1000);
            await ctx.context.internalAdapter.createVerificationValue({
              value: interim.user.id,
              identifier,
              expiresAt,
            });
            await ctx.context.internalAdapter.createVerificationValue({
              value: "0",
              identifier: "2fa-attempts-" + identifier,
              expiresAt,
            });
            const cookie = ctx.context.createAuthCookie("two_factor", { maxAge });
            await ctx.setSignedCookie(
              cookie.name,
              identifier,
              ctx.context.secret,
              cookie.attributes,
            );
            // OAuth returns to its existing browser route, which reads the pending challenge.
            if (ctx.path !== "/callback/:id")
              return ctx.json({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
          }),
        },
      ],
    },
  };
}

export const factorChallengeStatus = createAuthEndpoint(
  "/kipivo/factor-challenge",
  {
    method: "GET",
    metadata: { noStore: true },
  },
  async (ctx) => {
    const cookie = ctx.context.createAuthCookie("two_factor");
    const id = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
    const row = id && (await ctx.context.internalAdapter.findVerificationValue(id));
    const pending = !!row && new Date(row.expiresAt).getTime() > Date.now();
    if (!pending && id) expireCookie(ctx, cookie);
    return ctx.json({ pending });
  },
);
