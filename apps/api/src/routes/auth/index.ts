import { allowedOrigins, type createAuth } from "@kipivo/auth/server";
import type { Database } from "@kipivo/db";
import { Hono } from "hono";
import { desktopOAuthRoutes } from "./desktop-oauth";
import { loginMethodRoutes } from "./login-methods";

type AuthOptions = {
  baseURL: string | undefined;
  emailCodes: boolean;
  providers: readonly string[];
};

export function authRoutes(
  db: Database,
  auth: ReturnType<typeof createAuth>,
  { baseURL, emailCodes, providers }: AuthOptions,
) {
  const routes = new Hono();
  const trusted = allowedOrigins(baseURL);
  const origins = new Set(trusted);

  // Recovery and desktop sign-in can start before a session cookie exists.
  routes.use("*", async (c, next) => {
    if (c.req.method === "POST" && !origins.has(c.req.header("origin") ?? ""))
      return c.json({ error: "INVALID_ORIGIN" }, 403);
    return next();
  });
  routes.get("/capabilities", (c) => c.json({ emailCodes, providers }));
  routes.route("/", desktopOAuthRoutes(auth, trusted[0], providers));
  routes.route("/methods", loginMethodRoutes(db, auth, providers));

  // Web OAuth callbacks fall through the desktop handler to Better Auth.
  routes.all("*", (c) => auth.handler(c.req.raw));
  return routes;
}
