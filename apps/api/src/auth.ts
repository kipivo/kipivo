import { expo } from "@better-auth/expo";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { bearer } from "better-auth/plugins/bearer";
import {
  deviceAuthorization,
  redeemDeviceCode,
  type DeviceAuthorizationGrant,
} from "better-auth/plugins/device-authorization";
import { label } from "@kipivo/protocol";
import { z } from "zod";
import { personalWorkspace } from "./access";
import type { Db } from "./db";
import * as schema from "./db/schema/auth";
import { desktopExchange } from "./desktop-auth";
import { audit, log } from "./observability";
import { registerRunner } from "./runner-tokens";

export const authPath = "/api/auth";
export const deviceClientId = "kipivo-cli";
const mobileOrigin = "kipivo-mobile://";
const grantType = "urn:ietf:params:oauth:grant-type:device_code";

export interface AuthOptions {
  baseUrl: string;
  secret: string;
  github?: { clientId: string; clientSecret: string };
  devLogin?: boolean;
}

export function createAuth(db: Db, options: AuthOptions) {
  const devLogin = process.env.NODE_ENV !== "production" && options.devLogin === true;
  const requestSchemaFields = { runner_name: label };
  const grant: DeviceAuthorizationGrant = {
    requestSchemaFields,
    deviceCodeSchemaFields: { runnerName: { type: "string", required: true } },
    authorizeRequest: ({ request }) => {
      if (request.user_id) throw new APIError("BAD_REQUEST", { error: "invalid_request" });
      return {
        clientId: deviceClientId,
        deviceCodeFields: { runnerName: label.parse(request.runner_name) },
      };
    },
    assertSessionRedemption: () => {
      throw new APIError("BAD_REQUEST", { error: "invalid_grant" });
    },
    getVerificationContext: (code) => ({ runner_name: code.runnerName }),
  };
  const device = deviceAuthorization({
    grant,
    expiresIn: "10m",
    verificationUri: "/device",
    validateClient: (clientId) => clientId === deviceClientId,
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
        const result = await registerRunner(tx, workspace.id, redemptionContext);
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
  return betterAuth({
    logger: {
      level: "warn",
      log: (level) => log(level === "error" ? "error" : "warn", "auth_internal_event"),
    },
    baseURL: options.baseUrl,
    basePath: authPath,
    secret: options.secret,
    database: drizzleAdapter(db, { provider: "pg", schema }),
    advanced: { database: { generateId: () => Bun.randomUUIDv7() } },
    socialProviders: options.github ? { github: options.github } : {},
    databaseHooks: {
      session: {
        create: {
          after: async (session) => {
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
      device,
      {
        id: "kipivo",
        hooks: {
          before: [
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
          deviceRunnerToken,
          devLogin: devLoginEndpoint,
          desktopExchange: desktopExchange(db),
        },
      },
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
