import { BlockList } from "node:net";
import { clientIp, clientIpHeader } from "@kipivo/auth/proxy";
import { configuredSocialProviders, createAuth, type AuthSettings } from "@kipivo/auth/server";
import type { Database } from "@kipivo/db";
import { createRpcHandlers, restPrefix, rpcPrefix, type RelayConfig } from "@kipivo/rpc/server";
import { Hono } from "hono";
import { checkOrigin } from "./desktop.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createDesktopRoutes } from "./routes/desktop.js";
import { createSystemRoutes } from "./routes/system.js";

export function createApi(
  db: Database,
  settings: AuthSettings & {
    trustedPeers?: BlockList;
    relay?: RelayConfig;
    credentialEncryptionKey?: string;
    webSearchEnabled?: boolean;
  },
) {
  const auth = createAuth(db, settings);
  // Use the same effective key for all transports. A hidden menu is not an access check.
  const credentialEncryptionKey =
    settings.webSearchEnabled === false ? undefined : settings.credentialEncryptionKey;
  const capabilities = {
    providers: configuredSocialProviders(settings.socialProviders),
    email: Boolean(settings.sendEmail),
    webSearch: Boolean(credentialEncryptionKey),
    relay: Boolean(settings.relay),
  };
  const peers = settings.trustedPeers ?? new BlockList();
  const { rpc, rest } = createRpcHandlers({
    auth,
    db,
    capabilities,
    relay: settings.relay,
    credentialEncryptionKey,
  });
  const app = new Hono();

  app.use("/api/*", checkOrigin(settings.baseURL), async (c, next) => {
    const ip = clientIp(c.req.raw, peers);
    const headers = c.req.raw.headers;
    if (ip) headers.set(clientIpHeader, ip);
    else headers.delete(clientIpHeader);
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.route("/api", createSystemRoutes(settings.baseURL, db, capabilities));
  app.route("/api/auth", createAuthRoutes(auth));
  app.route("/api/desktop", createDesktopRoutes(db, credentialEncryptionKey));
  app.post(`${rpcPrefix}/*`, async (c) => (await rpc(c.req.raw)) ?? c.notFound());
  app.on(
    ["GET", "POST", "PUT", "PATCH", "DELETE"],
    `${restPrefix}/*`,
    async (c) => (await rest(c.req.raw)) ?? c.notFound(),
  );

  return app.fetch;
}
