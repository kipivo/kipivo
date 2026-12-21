import type { Database } from "@kipivo/db";
import * as schema from "@kipivo/db/schema";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { bearer } from "better-auth/plugins/bearer";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { magicLink } from "better-auth/plugins/magic-link";
import { and, desc, eq, gt, isNotNull, lt, ne } from "drizzle-orm";
import { clientIpHeader } from "./proxy.ts";

export const socialProviderIds = ["github", "google"] as const;
export type SocialProviderId = (typeof socialProviderIds)[number];

export interface OAuthProviderCredentials {
  clientId: string;
  clientSecret: string;
}

export type SocialProvidersConfig = Partial<Record<SocialProviderId, OAuthProviderCredentials>>;

export type AuthEmailMessage =
  | { kind: "verify-email"; to: string; name: string; url: string }
  | { kind: "reset-password"; to: string; name: string; url: string }
  | { kind: "magic-link"; to: string; url: string };

export type AuthEmailSender = (message: AuthEmailMessage) => Promise<void>;

export interface AuthSettings {
  baseURL: string;
  secret: string;
  socialProviders?: SocialProvidersConfig;
  sendEmail?: AuthEmailSender;
}

export function configuredSocialProviders(
  socialProviders?: SocialProvidersConfig,
): SocialProviderId[] {
  return socialProviderIds.filter((provider) => Boolean(socialProviders?.[provider]));
}

export interface UserSessionSummary {
  id: string;
  createdAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  current: boolean;
}

export async function hasCredentialPassword(db: Database, userId: string): Promise<boolean> {
  const rows = await db
    .select({ id: schema.account.id })
    .from(schema.account)
    .where(
      and(
        eq(schema.account.userId, userId),
        eq(schema.account.providerId, "credential"),
        isNotNull(schema.account.password),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function listActiveSessions(
  db: Database,
  userId: string,
  currentSessionId: string,
): Promise<UserSessionSummary[]> {
  const rows = await db
    .select({
      id: schema.session.id,
      createdAt: schema.session.createdAt,
      expiresAt: schema.session.expiresAt,
      ipAddress: schema.session.ipAddress,
      userAgent: schema.session.userAgent,
    })
    .from(schema.session)
    .where(and(eq(schema.session.userId, userId), gt(schema.session.expiresAt, new Date())))
    .orderBy(desc(schema.session.createdAt));
  return rows.map((row) => ({
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    ipAddress: row.ipAddress,
    userAgent: row.userAgent,
    current: row.id === currentSessionId,
  }));
}

export async function revokeUserSession(
  db: Database,
  userId: string,
  sessionId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(schema.session)
    .where(and(eq(schema.session.id, sessionId), eq(schema.session.userId, userId)))
    .returning({ id: schema.session.id });
  return deleted.length > 0;
}

export async function revokeOtherUserSessions(
  db: Database,
  userId: string,
  currentSessionId: string,
): Promise<number> {
  const now = new Date();
  const deleted = await db
    .delete(schema.session)
    .where(and(eq(schema.session.userId, userId), ne(schema.session.id, currentSessionId)))
    .returning({ expiresAt: schema.session.expiresAt });
  // Purge stale rows too, but count only sessions visible in the active list.
  return deleted.filter(({ expiresAt }) => expiresAt > now).length;
}

const desktopPrefix = "desktop_";

async function sessionRemoved(db: Database, token: string) {
  try {
    const rows = await db
      .select({ id: schema.session.id })
      .from(schema.session)
      .where(eq(schema.session.token, token))
      .limit(1);
    return rows.length === 0;
  } catch {
    return false;
  }
}

export function createAuth(
  db: Database,
  { baseURL, secret, socialProviders, sendEmail }: AuthSettings,
) {
  // Accept native bearer sessions without mirroring browser cookies into a response header.
  const transport = bearer();
  const providers: SocialProvidersConfig = {};
  if (socialProviders?.github) providers.github = socialProviders.github;
  if (socialProviders?.google) providers.google = socialProviders.google;

  return betterAuth({
    appName: "Kipivo",
    baseURL,
    trustedOrigins: [baseURL],
    secret,
    database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
    // Session management uses owned IDs over RPC. Provider credentials stay on the server.
    disabledPaths: [
      "/list-sessions",
      "/revoke-session",
      "/revoke-sessions",
      "/revoke-other-sessions",
      "/get-access-token",
      "/refresh-token",
      "/account-info",
      "/update-session",
    ],
    databaseHooks: {
      session: {
        create: {
          async before(session, ctx) {
            // Store the namespace as part of the random token. Adding it to a browser
            // token on the client cannot turn that token into a device session.
            if (ctx?.path === "/device/token") {
              return { data: { ...session, token: desktopPrefix + session.token } };
            }
          },
        },
      },
    },
    socialProviders: providers,
    account: {
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        trustedProviders: ["github", "google"],
        allowDifferentEmails: false,
        allowUnlinkingAll: false,
      },
    },
    plugins: [
      { ...transport, hooks: { before: transport.hooks.before } },
      deviceAuthorization({
        verificationUri: "/device",
        expiresIn: "10m",
        interval: "5s",
        validateClient: (id) => id === "kipivo-desktop",
        async onDeviceAuthRequest(_clientId, scope) {
          if (scope !== undefined) {
            throw new APIError("BAD_REQUEST", { message: "Invalid desktop request" });
          }
          await db.delete(schema.deviceCode).where(lt(schema.deviceCode.expiresAt, new Date()));
        },
      }),
      ...(sendEmail
        ? [
            magicLink({
              storeToken: "hashed",
              async sendMagicLink({ email, url }) {
                await sendEmail({ kind: "magic-link", to: email, url });
              },
            }),
          ]
        : []),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const auth = ctx.headers?.get("authorization");
        if (auth != null) {
          const token = auth.slice(7);
          if (
            (ctx.path !== "/get-session" && ctx.path !== "/sign-out") ||
            ctx.headers?.has("cookie") ||
            !/^Bearer [a-z0-9_]+$/i.test(auth) ||
            !token.startsWith(desktopPrefix)
          ) {
            throw new APIError("UNAUTHORIZED", {
              code: "INVALID_DESKTOP_SESSION",
              message: "Invalid desktop session",
            });
          }
        }
        if (ctx.path !== "/device/code") return;
        // The plugin parses form fields again after this hook. Desktop only sends JSON.
        const type = ctx.headers?.get("content-type") ?? "";
        if (
          !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(type) ||
          ctx.body?.user_id !== undefined ||
          ctx.body?.scope !== undefined
        ) {
          throw new APIError("BAD_REQUEST", { message: "Invalid desktop request" });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const result = ctx.context.returned;
        if (!result || typeof result !== "object" || result instanceof APIError) return;
        if (ctx.path === "/sign-out") {
          // Better Auth expires cookies even when the adapter failed to delete the row.
          // Check the same verified cookie for both HTTP and server-side RPC sign-out.
          const token = await ctx.getSignedCookie(
            ctx.context.authCookies.sessionToken.name,
            ctx.context.secret,
          );
          if (token && !(await sessionRemoved(db, token))) {
            throw new APIError("SERVICE_UNAVAILABLE", {
              code: "SESSION_REVOCATION_FAILED",
              message: "Could not confirm session revocation",
            });
          }
        }
        if (!ctx.request) return;
        // Keep the full session available to server-side calls only. The device
        // grant has its own access_token field and never issues a browser cookie.
        if ("session" in result && result.session && typeof result.session === "object") {
          return ctx.json({
            ...result,
            token: undefined,
            session: { ...result.session, token: undefined },
          });
        }
        if ("token" in result) return ctx.json({ ...result, token: undefined });
      }),
    },
    rateLimit: {
      customRules: {
        "/device/code": { window: 60, max: 5 },
        // Browsers sharing an IP may reload the verification page during sign-in.
        "/device": { window: 60, max: 10 },
        "/request-password-reset": { window: 60, max: 5 },
        "/send-verification-email": { window: 60, max: 5 },
      },
    },
    emailAndPassword: {
      enabled: true,
      revokeSessionsOnPasswordReset: true,
      ...(sendEmail
        ? {
            async sendResetPassword({ user, url }) {
              await sendEmail({ kind: "reset-password", to: user.email, name: user.name, url });
            },
          }
        : {}),
    },
    ...(sendEmail
      ? {
          emailVerification: {
            sendOnSignUp: true,
            autoSignInAfterVerification: true,
            async sendVerificationEmail({ user, url }) {
              await sendEmail({ kind: "verify-email", to: user.email, name: user.name, url });
            },
          },
        }
      : {}),
    session: { cookieCache: { enabled: false } },
    advanced: {
      cookiePrefix: "kipivo",
      disableOriginCheck: false,
      ipAddress: { ipAddressHeaders: [clientIpHeader] },
    },
    logger: { disabled: true },
    telemetry: { enabled: false },
  });
}
