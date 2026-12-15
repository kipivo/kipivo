import type { Database } from "@kipivo/db";
import type { SendCode } from "@kipivo/email";
import * as schema from "@kipivo/db/schema";
import { emailOTP } from "better-auth/plugins/email-otp";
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

export function allowedOrigins(value: string | undefined) {
  const origin = authOrigin(value);
  return origin === "http://127.0.0.1:3001" ? [origin, "http://127.0.0.1:5173"] : [origin];
}

export type { SendCode };

export function createAuth(
  db: Database,
  baseURL: string | undefined,
  secret: string | undefined,
  sendCode?: SendCode,
) {
  if (!secret || secret.trim().length < 32) {
    throw new Error("BETTER_AUTH_SECRET must contain at least 32 characters");
  }
  const origin = authOrigin(baseURL);
  return betterAuth({
    appName: "Kipivo Next",
    baseURL: origin,
    // Vite forwards the browser's original Origin header to the loopback API.
    trustedOrigins: allowedOrigins(origin),
    secret,
    database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: !!sendCode,
      revokeSessionsOnPasswordReset: true,
    },
    // Keep password sign-in as the only login method. OTPs are for account
    // verification and password recovery, never a second login endpoint.
    disabledPaths: [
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
              void sendCode(email, otp, type).catch(() =>
                console.error("Account email delivery failed"),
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
