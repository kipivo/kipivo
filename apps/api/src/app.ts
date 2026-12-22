import { BlockList } from "node:net";
import { clientIp, clientIpHeader } from "@kipivo/auth/proxy";
import { configuredSocialProviders, createAuth, type AuthSettings } from "@kipivo/auth/server";
import type { Database } from "@kipivo/db";
import { COMMON_ERROR_STATUSES } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import { checkOrigin } from "./desktop.js";
import type { RelayConfig } from "./env.js";
import { router } from "./rpc.js";

const rpcPrefix = "/api/rpc";

export function createApi(
  db: Database,
  settings: AuthSettings & { trustedPeers?: BlockList; relay?: RelayConfig },
) {
  const auth = createAuth(db, settings);
  const capabilities = {
    providers: configuredSocialProviders(settings.socialProviders),
    email: Boolean(settings.sendEmail),
  };
  const peers = settings.trustedPeers ?? new BlockList();
  const rpc = new RPCHandler(router, {
    errorStatuses: { ...COMMON_ERROR_STATUSES, SESSION_REVOCATION_FAILED: 503 },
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

  app.get("/api/health", (c) => c.json({ ok: true }));
  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

  app.post(`${rpcPrefix}/*`, async (c) => {
    const setCookies: string[] = [];
    const { matched, response } = await rpc.handle(c.req.raw, {
      prefix: rpcPrefix,
      context: {
        auth,
        db,
        capabilities,
        relay: settings.relay,
        headers: c.req.raw.headers,
        setCookies,
      },
    });
    if (!matched) return c.notFound();
    for (const cookie of setCookies) response.headers.append("set-cookie", cookie);
    return response;
  });

  return app.fetch;
}
