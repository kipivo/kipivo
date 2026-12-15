import { createAuth } from "@kipivo/auth/server";
import type { Database } from "@kipivo/db";
import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import { router } from "./rpc";

const rpcPrefix = "/api/rpc";

export function createApi(db: Database, baseURL: string | undefined, secret: string | undefined) {
  const auth = createAuth(db, baseURL, secret);
  const rpc = new RPCHandler(router);
  const app = new Hono();

  app.get("/api/health", (c) => c.json({ ok: true }));
  app.all("/api/auth/*", (c) => auth.handler(c.req.raw));
  app.post(`${rpcPrefix}/*`, async (c) => {
    const setCookies: string[] = [];
    const { matched, response } = await rpc.handle(c.req.raw, {
      prefix: rpcPrefix,
      context: { auth, headers: c.req.raw.headers, setCookies },
    });
    if (!matched) return c.notFound();
    if (setCookies.length === 0) return response;
    const headers = new Headers(response.headers);
    for (const cookie of setCookies) {
      headers.append("set-cookie", cookie);
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  });

  return app.fetch;
}
