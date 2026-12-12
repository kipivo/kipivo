import type { OAuthProvider } from "@kipivo/auth";
import { InMemoryNativeAuthCodeStore, type NativeAuthCodeStore } from "@kipivo/auth/server";
import type { CloudDatabase } from "@kipivo/db";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { DEFAULT_ALLOWED_ORIGINS, DEFAULT_API_VERSION } from "./env.js";
import { createAuthRoutes } from "./http/auth.js";
import { createChannelRoutes } from "./http/channels.js";
import { createHealthRoutes } from "./http/health.js";
import { createRelayRoutes } from "./http/relay.js";
import type { EmailDeliveryPort } from "./lib/email.js";
import { StatelessRelayHub } from "./relay/hub.js";
import { createRpcRoutes } from "./rpc/index.js";
import { AuthService, type OAuthProviderConfig } from "./services/auth.service.js";
import { DeviceService } from "./services/device.service.js";
import { type CloudApiStore, InMemoryCloudApiStore } from "./store/index.js";

export interface CreateCloudApiAppOptions {
  db?: CloudDatabase;
  store?: CloudApiStore;
  authCodes?: NativeAuthCodeStore;
  relayHub?: StatelessRelayHub;
  channelFetchImpl?: typeof fetch;
  emailDelivery?: EmailDeliveryPort | null;
  oauthConfigs?: Partial<Record<OAuthProvider, OAuthProviderConfig>>;
  allowDevTokenPreview?: boolean;
  authSecret?: string;
  authBaseUrl?: string;
  appWebOrigin?: string;
  readyPromise?: Promise<unknown>;
  allowedOrigins?: string[];
  cookieSecure?: boolean;
  apiVersion?: string;
  nowMs?: () => number;
}

export function createCloudApiApp(options: CreateCloudApiAppOptions = {}): Hono {
  const store = options.store ?? new InMemoryCloudApiStore();
  const nowMs = options.nowMs ?? (() => Date.now());
  const authCodes = options.authCodes ?? new InMemoryNativeAuthCodeStore(nowMs);
  const relayHub =
    options.relayHub ?? new StatelessRelayHub({ nowIso: () => new Date(nowMs()).toISOString() });
  const allowedOrigins = options.allowedOrigins ?? [...DEFAULT_ALLOWED_ORIGINS];
  const cookieSecure = options.cookieSecure ?? false;
  const apiVersion = options.apiVersion ?? DEFAULT_API_VERSION;

  const authService = new AuthService({
    authCodes,
    nowMs,
    trustedOrigins: allowedOrigins,
    cookieSecure,
    ...(options.db ? { db: options.db } : {}),
    ...(options.authBaseUrl ? { baseURL: options.authBaseUrl } : {}),
    ...(options.authSecret ? { secret: options.authSecret } : {}),
    ...(options.allowDevTokenPreview !== undefined
      ? { allowDevTokenPreview: options.allowDevTokenPreview }
      : {}),
    ...(options.oauthConfigs ? { oauthConfigs: options.oauthConfigs } : {}),
    ...(options.emailDelivery !== undefined ? { emailDelivery: options.emailDelivery } : {}),
    ...(options.appWebOrigin ? { appWebOrigin: options.appWebOrigin } : {}),
  });
  const deviceService = new DeviceService({
    store,
    nowMs,
    onRevoked(userId, deviceId) {
      relayHub.disconnectDevice(userId, deviceId);
    },
  });

  const app = new Hono();

  app.use(
    "*",
    cors({
      origin: (origin) => (allowedOrigins.includes(origin) ? origin : ""),
      credentials: true,
    }),
  );

  if (options.readyPromise) {
    app.use("/api/*", async (_c, next) => {
      await options.readyPromise;
      await next();
    });
    app.use("/rpc/*", async (_c, next) => {
      await options.readyPromise;
      await next();
    });
  }

  app.route("/health", createHealthRoutes({ apiVersion }));
  app.route("/api/auth", createAuthRoutes({ authService, deviceService, cookieSecure }));
  app.route("/api/relay", createRelayRoutes({ authService, deviceService, relayHub }));
  app.route(
    "/api/channels",
    createChannelRoutes({
      authService,
      ...(options.channelFetchImpl ? { fetchImpl: options.channelFetchImpl } : {}),
    }),
  );
  app.route("/rpc", createRpcRoutes({ authService, deviceService, apiVersion }));

  return app;
}
