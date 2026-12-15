import { allowedOrigins, createAuth, type SendCode } from "@kipivo/auth/server";
import {
  deleteUserPreference,
  getUserPreference,
  putUserPreference,
  type Database,
} from "@kipivo/db";
import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import { z } from "zod";
import { router } from "./rpc";

const rpcPrefix = "/api/rpc";

const putPreferenceSchema = z.object({
  theme: z.enum(["system", "light", "dark"]),
  expectedRevision: z.number().int().min(0),
});

const deletePreferenceSchema = z.object({
  expectedRevision: z.number().int().min(1),
});

export function createApi(
  db: Database,
  baseURL: string | undefined,
  secret: string | undefined,
  sendCode?: SendCode,
) {
  const auth = createAuth(db, baseURL, secret, sendCode);
  const rpc = new RPCHandler(router);
  const app = new Hono();

  app.get("/api/health", (c) => c.json({ ok: true }));
  app.get("/api/auth/capabilities", (c) => c.json({ emailCodes: !!sendCode }));
  // Recovery starts before there is a cookie. Check the request origin even
  // when the auth library has no existing session to validate.
  const origins = new Set(allowedOrigins(baseURL));
  app.all("/api/auth/*", async (c) => {
    if (c.req.method === "POST" && !origins.has(c.req.header("origin") ?? ""))
      return c.json({ error: "INVALID_ORIGIN" }, 403);
    return auth.handler(c.req.raw);
  });

  app.get("/api/sync/preferences", async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "UNAUTHORIZED" }, 401);
    const state = await getUserPreference(db, session.user.id);
    return c.json(state);
  });

  app.put("/api/sync/preferences", async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "UNAUTHORIZED" }, 401);
    const body = await c.req.json().catch(() => null);
    const parsed = putPreferenceSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "INVALID_PREFERENCE_PAYLOAD" }, 400);
    }
    const result = await putUserPreference(
      db,
      session.user.id,
      parsed.data.theme,
      parsed.data.expectedRevision,
    );
    if (!result.ok) {
      return c.json({ error: "REVISION_CONFLICT", current: result.current }, 409);
    }
    return c.json(result.state);
  });

  app.delete("/api/sync/preferences", async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "UNAUTHORIZED" }, 401);
    const body = await c.req.json().catch(() => null);
    const parsed = deletePreferenceSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: "REVISION_REQUIRED", current: await getUserPreference(db, session.user.id) },
        400,
      );
    }
    const result = await deleteUserPreference(db, session.user.id, parsed.data.expectedRevision);
    if (!result.ok) {
      return c.json({ error: "REVISION_CONFLICT", current: result.current }, 409);
    }
    return c.json(result.state);
  });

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
