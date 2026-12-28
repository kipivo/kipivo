import type { createAuth } from "@kipivo/auth/server";
import { Hono } from "hono";

export function createAuthRoutes(auth: ReturnType<typeof createAuth>) {
  const routes = new Hono();
  routes.on(["GET", "POST"], "/*", (c) => auth.handler(c.req.raw));
  return routes;
}
