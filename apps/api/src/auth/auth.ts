import { bindAuthDatabase, isFrozen } from "./frozen";
import type { RateLimiter } from "../control-plane/rate-limit";
import type { EmailAdapter } from "./email";
import { limitSessions, revokeOtherSessions } from "./sessions";
import { expo } from "@better-auth/expo";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthEndpoint, createAuthMiddleware, isAPIError } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { bearer } from "better-auth/plugins/bearer";
import {
  deviceAuthorization,
  redeemDeviceCode,
  type DeviceAuthorizationGrant,
} from "better-auth/plugins/device-authorization";
import { label } from "@kipivo/protocol";
import { z } from "zod";
import { personalWorkspace } from "../access";
import type { Db } from "../db";
import * as coreSchema from "../db/schema/auth";
import * as oauthSchema from "../db/schema/oauth";
import { factorChallengeStatus, passkeyPlugin, twoFactorPlugin } from "./factors";
import { guardPasskeyManagement } from "./step-up";
import { checkTurnstile, type TurnstileOptions } from "./turnstile";
import { mcpOAuth } from "./mcp-oauth";
import { nativeExchange } from "./desktop-auth";
import { audit, log, safeError } from "../observability";
import { registerRunner } from "../runners/runner-tokens";

export const authPath = "/api/auth";
export const deviceClientId = "kipivo-cli";
export const userDeviceClientId = "kipivo-cli-user";
const mobileOrigin = "kipivo-mobile://";
const grantType = "urn:ietf:params:oauth:grant-type:device_code";

export interface AuthOptions {
  baseUrl: string;
  secret: string;
  github?: { clientId: string; clientSecret: string };
  devLogin?: boolean;
  maxSessions?: number;
  email?: EmailAdapter;
  turnstile?: TurnstileOptions;
}

export function createAuth(
  db: Db,
  options: AuthOptions,
  secondaryStorage?: RateLimiter["secondaryStorage"],
) {
  const { email } = options;
  const devLogin = process.env.NODE_ENV !== "production" && options.devLogin === true;
  const allowSignup = !["0", "false"].includes(
    process.env.KIPIVO_ALLOW_SIGNUP?.trim().toLowerCase() ?? "",
  );
  const allowedEmails = new Set(
    process.env.KIPIVO_ALLOWED_EMAILS?.split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
  const providers = createAuthEndpoint("/providers", { method: "GET" }, async (ctx) => {
    ctx.setHeader("Cache-Control", "no-store");
    return ctx.json({
      github: !!options.github,
      emailPassword: true,
      allowSignup,
      devLogin,
      passwordReset: !!email,
      turnstileSiteKey: options.turnstile?.siteKey,
    });
  });
  const requestSchemaFields = { runner_name: label.optional() };
  const grant: DeviceAuthorizationGrant<typeof requestSchemaFields> = {
    requestSchemaFields,
    deviceCodeSchemaFields: { runnerName: { type: "string", required: true } },
    authorizeRequest: ({ request }) => {
      if (request.user_id || request.scope)
        throw new APIError("BAD_REQUEST", { error: "invalid_request" });
      if (request.client_id === userDeviceClientId && request.runner_name === undefined)
        return { clientId: userDeviceClientId, deviceCodeFields: { runnerName: "" } };
      if (request.client_id !== deviceClientId || !request.runner_name)
        throw new APIError("BAD_REQUEST", { error: "invalid_request" });
      return {
        clientId: deviceClientId,
        deviceCodeFields: { runnerName: request.runner_name },
      };
    },
    assertSessionRedemption: ({ deviceCode }) => {
      if (deviceCode.clientId !== userDeviceClientId)
        throw new APIError("BAD_REQUEST", { error: "invalid_grant" });
    },
    getVerificationContext: (code) =>
      code.clientId === deviceClientId ? { runner_name: code.runnerName } : undefined,
  };
  const device = deviceAuthorization({
    grant,
    expiresIn: "10m",
    verificationUri: "/device",
    validateClient: (clientId) => clientId === deviceClientId || clientId === userDeviceClientId,
  });
  const deviceRunnerToken = createAuthEndpoint(
    "/device/runner-token",
    {
      method: "POST",
      body: z.object({
        grant_type: z.literal(grantType),
        device_code: z.string().min(1).max(191),
        client_id: z.literal(deviceClientId),
      }),
      metadata: { noStore: true },
    },
    async (ctx) => {
      const { body } = ctx;
      const { user, redemptionContext } = await redeemDeviceCode({
        ctx,
        deviceCode: body.device_code,
        authorizeRedemption: (code) => {
          if (code.clientId !== body.client_id)
            throw new APIError("BAD_REQUEST", { error: "invalid_grant" });
          return {
            ownershipWhere: { field: "clientId", value: body.client_id },
            context: undefined,
          };
        },
        prepareRedemption: (code) => label.parse(code.runnerName),
      });
      const registration = await db.transaction(async (tx) => {
        const workspace = await personalWorkspace(tx, user.id);
        const result = await registerRunner(tx, workspace.id, redemptionContext, user.id);
        return { ...result, workspaceId: workspace.id };
      });
      audit("runner_registered", {
        user_id: user.id,
        workspace_id: registration.workspaceId,
        runner_id: registration.runnerId,
      });
      return ctx.json({
        runner_id: registration.runnerId,
        runner_token: registration.runnerToken,
        token_type: "Bearer",
      });
    },
  );

  const devLoginEndpoint = createAuthEndpoint(
    "/dev-login",
    {
      method: "POST",
      body: z.object({ username: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/) }),
      metadata: { noStore: true },
    },
    async (ctx) => {
      if (!devLogin) throw new APIError("NOT_FOUND");
      const { username } = ctx.body;
      const email = `${username}@kipivo-dev.invalid`;
      const adapter = ctx.context.internalAdapter;
      const found = await adapter.findUserByEmail(email);
      const user =
        found?.user ??
        (await adapter.createUser({ name: username, email, emailVerified: false }, ctx));
      await personalWorkspace(db, user.id);
      const session = await adapter.createSession(user.id);
      if (!session) throw new APIError("INTERNAL_SERVER_ERROR");
      await setSessionCookie(ctx, { user, session });
      return ctx.json({ userId: user.id });
    },
  );
  const oauth = mcpOAuth(db, options.baseUrl);
  const auth = betterAuth({
    logger: {
      level: "warn",
      log: (level) => log(level === "error" ? "error" : "warn", "auth_internal_event"),
    },
    onAPIError: {
      onError(error) {
        if (!isAPIError(error) || error.statusCode >= 500)
          log("error", "auth_request_failed", safeError(error));
      },
    },
    baseURL: options.baseUrl,
    basePath: authPath,
    secret: options.secret,
    database: drizzleAdapter(db, { provider: "pg", schema: { ...coreSchema, ...oauthSchema } }),
    advanced: {
      database: { generateId: () => Bun.randomUUIDv7() },
      ipAddress: { ipAddressHeaders: ["x-kipivo-client-ip"] },
    },
    secondaryStorage,
    session: { storeSessionInDatabase: true },
    verification: { storeInDatabase: true },
    disabledPaths: [
      // List through account.listSessions, which never returns bearer credentials.
      "/list-sessions",
      "/two-factor/disable",
      "/two-factor/get-totp-uri",
      "/two-factor/generate-backup-codes",
      ...(!email ? ["/request-password-reset", "/reset-password", "/reset-password/:token"] : []),
    ],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      requireEmailVerification: false,
      disableSignUp: !allowSignup,
      revokeSessionsOnPasswordReset: true,
      ...(email && {
        resetPasswordTokenExpiresIn: 30 * 60,
        sendResetPassword: async ({ user, token }) => {
          const url = new URL("/reset-password", options.baseUrl);
          url.searchParams.set("token", token);
          try {
            await email.sendPasswordReset({ to: user.email, url: url.href });
          } catch (error) {
            log("error", "password_reset_email_failed", safeError(error));
          }
        },
        onPasswordReset: async ({ user }) => {
          audit("password_reset", { user_id: user.id });
        },
      }),
    },
    rateLimit: {
      enabled: process.env.NODE_ENV !== "test",
      storage: secondaryStorage ? "secondary-storage" : "memory",
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 5 },
      },
    },
    socialProviders: options.github ? { github: options.github } : {},
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            if (await isFrozen(db, session.userId)) throw new APIError("FORBIDDEN");
          },
          after: async (session) => {
            await limitSessions(db, session.userId, options.maxSessions ?? 10);
            audit("login_succeeded", { user_id: session.userId });
          },
        },
      },
      user: {
        create: {
          after: async (user) => {
            await personalWorkspace(db, user.id);
          },
        },
      },
    },
    trustedOrigins: [mobileOrigin],
    plugins: [
      expo(),
      bearer(),
      passkeyPlugin(options.baseUrl),
      twoFactorPlugin(),
      device,
      oauth.provider,
      {
        id: "kipivo",
        hooks: {
          after: [
            {
              matcher: ({ path }) => path === "/device/token",
              handler: createAuthMiddleware(async (ctx) => {
                const established = ctx.context.newSession;
                if (established)
                  audit("cli_session_created", {
                    user_id: established.user.id,
                    session_id: established.session.id,
                  });
              }),
            },
            {
              matcher: ({ path }) => path === "/two-factor/verify-totp",
              handler: createAuthMiddleware(async (ctx) => {
                const current = ctx.context.session;
                const established = ctx.context.newSession;
                if (
                  current?.user.id === established?.user.id &&
                  established?.user.twoFactorEnabled &&
                  !current?.user.twoFactorEnabled
                )
                  await revokeOtherSessions(db, established.user.id, established.session.id);
              }),
            },
          ],
          before: [
            {
              matcher: ({ path }) =>
                path === "/passkey/verify-registration" || path === "/passkey/delete-passkey",
              handler: guardPasskeyManagement(db),
            },
            ...(options.turnstile
              ? [
                  {
                    matcher: ({ path }: { path?: string }) =>
                      path === "/sign-up/email" || path === "/sign-in/email",
                    handler: checkTurnstile(options.turnstile, options.baseUrl),
                  },
                ]
              : []),
            {
              matcher: (context) => context.path === "/sign-up/email",
              handler: createAuthMiddleware(async (ctx) => {
                if (!allowSignup)
                  throw new APIError("FORBIDDEN", {
                    code: "SIGNUP_DISABLED",
                    message: "Email sign-up is disabled",
                  });
                if (
                  allowedEmails.size &&
                  !allowedEmails.has(
                    String(ctx.body?.email ?? "")
                      .trim()
                      .toLowerCase(),
                  )
                )
                  throw new APIError("FORBIDDEN", {
                    code: "SIGNUP_EMAIL_NOT_ALLOWED",
                    message: "This email is not allowed to sign up",
                  });
              }),
            },
            {
              matcher: (context) =>
                context.path === "/sign-in/social" &&
                context.headers?.get("expo-origin") === mobileOrigin,
              handler: createAuthMiddleware(async (ctx) => {
                if (
                  ctx.body?.callbackURL !== `${mobileOrigin}sign-in` ||
                  ctx.body.newUserCallbackURL ||
                  ctx.body.errorCallbackURL
                ) {
                  throw new APIError("FORBIDDEN", { message: "Invalid native callback URL" });
                }
              }),
            },
          ],
        },
        endpoints: {
          factorChallengeStatus,
          ...oauth.endpoints,
          deviceRunnerToken,
          devLogin: devLoginEndpoint,
          providers,
          desktopExchange: nativeExchange(db, "desktop"),
          mobileExchange: nativeExchange(db, "mobile"),
        },
      },
    ],
  });
  bindAuthDatabase(auth, db);
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;

const auditedAuthPaths = new Map([
  [`${authPath}/sign-in/email`, "email_login"],
  [`${authPath}/sign-in/social`, "social_login_start"],
  [`${authPath}/sign-up/email`, "email_signup"],
  [`${authPath}/sign-out`, "logout"],
  [`${authPath}/change-password`, "password_change"],
  [`${authPath}/revoke-session`, "auth_session_revoke"],
  [`${authPath}/revoke-sessions`, "auth_sessions_revoke"],
  [`${authPath}/revoke-other-sessions`, "auth_other_sessions_revoke"],
]);

export async function handleAuthRequest(auth: Auth, request: Request) {
  const path = new URL(request.url).pathname.replace(/\/+$/, "");
  const event = request.method === "POST" && auditedAuthPaths.get(path);
  const response = await auth.handler(request);
  if (event) audit(event, { status: response.status });
  return response;
}
