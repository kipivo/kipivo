import { InMemoryNativeAuthCodeStore, type NativeAuthCodeStore } from "@kipivo/auth/server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { DEFAULT_ALLOWED_ORIGINS, DEFAULT_API_VERSION } from "./env.js";
import { createAuthRoutes } from "./http/auth.js";
import { createChannelRoutes } from "./http/channels.js";
import { createHealthRoutes } from "./http/health.js";
import { createRelayRoutes } from "./http/relay.js";
import { StatelessRelayHub } from "./relay/hub.js";
import { createRpcRoutes } from "./rpc/index.js";
import { AuthService } from "./services/auth.service.js";
import { DeviceService } from "./services/device.service.js";
import { type CloudApiStore, InMemoryCloudApiStore } from "./store/index.js";

export interface CreateCloudApiAppOptions {
  store?: CloudApiStore;
  authCodes?: NativeAuthCodeStore;
  relayHub?: StatelessRelayHub;
  channelFetchImpl?: typeof fetch;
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

  const authService = new AuthService({ store, authCodes, nowMs });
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
