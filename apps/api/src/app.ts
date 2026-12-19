import { createAuth, type AuthSettings } from "@kipivo/auth/server";
import type { Database } from "@kipivo/db";
import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import { router } from "./rpc.ts";

const rpcPrefix = "/api/rpc";

export function createApi(db: Database, settings: AuthSettings) {
  const auth = createAuth(db, settings);
  const rpc = new RPCHandler(router);
  const app = new Hono();

  app.use("/api/*", async (c, next) => {
    if (c.req.method === "POST" && c.req.header("Origin") !== settings.baseURL) {
      return c.json({ error: "INVALID_ORIGIN" }, 403);
    }
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.get("/api/health", (c) => c.json({ ok: true }));
  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

  app.post(`${rpcPrefix}/*`, async (c) => {
    const setCookies: string[] = [];
    const { matched, response } = await rpc.handle(c.req.raw, {
      prefix: rpcPrefix,
      context: { auth, headers: c.req.raw.headers, setCookies },
    });
    if (!matched) return c.notFound();
    for (const cookie of setCookies) response.headers.append("set-cookie", cookie);
    return response;
  });

  return app.fetch;
}
