import type { createAuth } from "@kipivo/auth/server";
import { loginMethods, removeLoginMethod, type Database } from "@kipivo/db";
import { Hono } from "hono";
import { socialProvider, unlinkMethodSchema } from "./schemas";

export function loginMethodRoutes(
  db: Database,
  auth: ReturnType<typeof createAuth>,
  providers: readonly string[],
) {
  const routes = new Hono();

  routes.get("/", async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "unauthorized" }, 401);
    const rows = await loginMethods(db, session.user.id);
    c.header("cache-control", "no-store");
    return c.json({
      password: rows.some((row) => row.provider === "credential" && row.hasPassword),
      accounts: rows
        .filter((row) => socialProvider.safeParse(row.provider).success)
        .map(({ id, provider }) => ({ id, provider })),
    });
  });

  routes.post("/unlink", async (c) => {
    const input = unlinkMethodSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_account" }, 400);
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "unauthorized" }, 401);
    const { sessionConfig } = await auth.$context;
    if (Date.now() - session.session.createdAt.getTime() >= sessionConfig.freshAge * 1000)
      return c.json({ error: "reauthenticate" }, 403);
    const result = await removeLoginMethod(db, session.user.id, input.data.id, providers);
    if (result !== "ok") return c.json({ error: result }, 409);
    return c.json({ removed: true });
  });
  return routes;
}
