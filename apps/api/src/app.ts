import {
  allowedOrigins,
  createAuth,
  type SendCode,
  type SocialProviders,
} from "@kipivo/auth/server";
import {
  deleteUserPreference,
  getUserPreference,
  putUserPreference,
  type Database,
} from "@kipivo/db";
import { RPCHandler } from "@orpc/server/fetch";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { authRoutes } from "./routes/auth";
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
  social: SocialProviders = {},
) {
  const auth = createAuth(db, baseURL, secret, sendCode, social);
  const rpc = new RPCHandler(router);
  const app = new Hono();

  const origins = new Set(allowedOrigins(baseURL));
  const requireJsonWrite: MiddlewareHandler = async (c, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return next();
    if (!origins.has(c.req.header("origin") ?? "")) return c.json({ error: "INVALID_ORIGIN" }, 403);
    const type = c.req.header("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    // oRPC omits Content-Type for me(), which takes no input.
    if (
      c.req.method === "POST" &&
      c.req.path === `${rpcPrefix}/me` &&
      type === undefined &&
      c.req.raw.body === null
    )
      return next();
    if (type !== "application/json") return c.json({ error: "UNSUPPORTED_MEDIA_TYPE" }, 415);
    return next();
  };
  app.use("/api/sync/*", requireJsonWrite);
  app.use(`${rpcPrefix}/*`, requireJsonWrite);
  app.get("/api/health", (c) => c.json({ ok: true }));
  app.route(
    "/api/auth",
    authRoutes(db, auth, {
      baseURL,
      emailCodes: !!sendCode,
      providers: Object.keys(social),
    }),
  );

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
