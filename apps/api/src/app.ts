import { BlockList } from "node:net";
import { clientIp, clientIpHeader } from "@kipivo/auth/proxy";
import { configuredSocialProviders, createAuth, type AuthSettings } from "@kipivo/auth/server";
import type { Database } from "@kipivo/db";
import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import { router } from "./rpc.ts";

const rpcPrefix = "/api/rpc";

export function createApi(db: Database, settings: AuthSettings & { trustedPeers?: BlockList }) {
  const auth = createAuth(db, settings);
  const capabilities = {
    providers: configuredSocialProviders(settings.socialProviders),
    email: Boolean(settings.sendEmail),
  };
  const peers = settings.trustedPeers ?? new BlockList();
  const rpc = new RPCHandler(router);
  const app = new Hono();

  app.use("/api/*", async (c, next) => {
    if (c.req.method === "POST" && c.req.header("Origin") !== settings.baseURL) {
      return c.json({ error: "INVALID_ORIGIN" }, 403);
    }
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
      context: { auth, db, capabilities, headers: c.req.raw.headers, setCookies },
    });
    if (!matched) return c.notFound();
    for (const cookie of setCookies) response.headers.append("set-cookie", cookie);
    return response;
  });

  return app.fetch;
}
