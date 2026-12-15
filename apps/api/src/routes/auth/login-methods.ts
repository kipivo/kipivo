import type { createAuth } from "@kipivo/auth/server";
import { deleteUserAccount, loginMethods, removeLoginMethod, type Database } from "@kipivo/db";
import { Hono } from "hono";
import {
  deleteAccountSchema,
  setPasswordSchema,
  socialProvider,
  unlinkMethodSchema,
} from "./schemas";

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

  routes.post("/password", async (c) => {
    c.header("cache-control", "no-store");
    const input = setPasswordSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_password" }, 400);
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "unauthorized" }, 401);
    const { sessionConfig } = await auth.$context;
    if (Date.now() - session.session.createdAt.getTime() >= sessionConfig.freshAge * 1000)
      return c.json({ error: "reauthenticate" }, 403);
    try {
      await auth.api.setPassword({
        headers: c.req.raw.headers,
        body: { newPassword: input.data.newPassword },
      });
      return c.json({ status: true });
    } catch (error) {
      const code =
        error && typeof error === "object" && "body" in error
          ? (error.body as { code?: string } | undefined)?.code
          : undefined;
      if (code === "PASSWORD_ALREADY_SET") return c.json({ error: "already_set" }, 409);
      return c.json({ error: "invalid_password" }, 400);
    }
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

  routes.post("/delete-account", async (c) => {
    c.header("cache-control", "no-store");
    const input = deleteAccountSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "email_mismatch" }, 400);
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "unauthorized" }, 401);
    const ctx = await auth.$context;
    if (Date.now() - session.session.createdAt.getTime() >= ctx.sessionConfig.freshAge * 1000)
      return c.json({ error: "reauthenticate" }, 403);
    if (input.data.confirmEmail.toLowerCase() !== session.user.email.toLowerCase())
      return c.json({ error: "email_mismatch" }, 400);
    const credential = await ctx.internalAdapter.findCredentialAccount(session.user.id);
    if (credential?.password) {
      if (
        !input.data.password ||
        !(await ctx.password.verify({ hash: credential.password, password: input.data.password }))
      )
        return c.json({ error: "invalid_password" }, 401);
    }
    const deleted = await deleteUserAccount(db, session.user.id);
    if (!deleted) return c.json({ error: "unauthorized" }, 401);
    const tokenCookie = ctx.authCookies.sessionToken;
    c.header(
      "set-cookie",
      `${tokenCookie.name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${tokenCookie.attributes.secure ? "; Secure" : ""}`,
    );
    return c.json({ deleted: true });
  });
  return routes;
}
