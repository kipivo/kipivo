import type { Database } from "@kipivo/db";
import { deliveryDiagnostic, type SendCode } from "@kipivo/email";
import * as schema from "@kipivo/db/schema";
import { emailOTP } from "better-auth/plugins/email-otp";
import { createAuthMiddleware, freshSessionMiddleware } from "better-auth/api";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";

function authOrigin(value: string | undefined) {
  const url = value && URL.parse(value);
  if (
    !url ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  ) {
    throw new Error("BETTER_AUTH_URL must be an HTTPS origin or a local HTTP origin");
  }
  return url.origin;
}

export function allowedOrigins(value: string | undefined): [string, ...string[]] {
  const origin = authOrigin(value);
  return origin === "http://127.0.0.1:3001" ? [origin, "http://127.0.0.1:5173"] : [origin];
}

export type { SendCode };

export type SocialProvider = "google" | "github";
export type SocialProviders = Partial<
  Record<SocialProvider, { clientId: string; clientSecret: string }>
>;

// Kipivo uses providers for identity only. Discard their API tokens before persistence.
const discardTokens = async () => ({
  data: { accessToken: null, refreshToken: null, idToken: null },
});

export function createAuth(
  db: Database,
  baseURL: string | undefined,
  secret: string | undefined,
  sendCode?: SendCode,
  socialProviders: SocialProviders = {},
) {
  if (!secret || secret.trim().length < 32) {
    throw new Error("BETTER_AUTH_SECRET must contain at least 32 characters");
  }
  const origin = authOrigin(baseURL);
  return betterAuth({
    appName: "Kipivo",
    baseURL: origin,
    // Vite forwards the browser's original Origin header to the loopback API.
    trustedOrigins: allowedOrigins(origin),
    secret,
    database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
    socialProviders,
    // Desktop exchanges only the signed session token. Always consult the
    // database so revoked sessions cannot be restored from a cached cookie.
    session: { cookieCache: { enabled: false } },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Both the web client and desktop handoff enter this endpoint.
        if (ctx.path === "/link-social") await freshSessionMiddleware(ctx);
      }),
    },
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: [],
        disableImplicitLinking: true,
        allowDifferentEmails: false,
        allowUnlinkingAll: false,
      },
    },
    user: {
      validateUserInfo({ user, source }) {
        if (source.method === "oauth" && user.emailVerified !== true)
          return { error: "email_not_verified" };
      },
    },
    databaseHooks: {
      account: { create: { before: discardTokens }, update: { before: discardTokens } },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: !!sendCode,
      revokeSessionsOnPasswordReset: true,
    },
    // OTPs are only for verification/recovery. Unlinking goes through our
    // serialized last-method check and provider tokens are never exposed.
    disabledPaths: [
      "/unlink-account",
      "/get-access-token",
      "/refresh-token",
      "/account-info",
      "/sign-in/email-otp",
      "/forget-password/email-otp",
      "/email-otp/check-verification-otp",
    ],
    plugins: sendCode
      ? [
          emailOTP({
            overrideDefaultEmailVerification: true,
            disableSignUp: true,
            storeOTP: "hashed",
            expiresIn: 300,
            allowedAttempts: 3,
            async sendVerificationOTP({ email, otp, type }) {
              if (type !== "email-verification" && type !== "forget-password") return;
              // Return the same acknowledgement even for unknown addresses or
              // delivery failures. Never forward provider errors to the caller or log.
              void sendCode(email, otp, type).catch((error: unknown) =>
                console.error("Account email delivery failed", deliveryDiagnostic(error)),
              );
            },
          }),
        ]
      : [],
    // Keep origin validation enabled even when Better Auth detects a test runner.
    advanced: { cookiePrefix: "kipivo-next", disableOriginCheck: false },
    logger: { disabled: true },
    telemetry: { enabled: false },
  });
}
export { desktopOAuth } from "./desktop";
