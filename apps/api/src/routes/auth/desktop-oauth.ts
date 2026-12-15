import { desktopOAuth, type createAuth } from "@kipivo/auth/server";
import { Hono } from "hono";
import { desktopExchangeSchema, desktopStartSchema } from "./schemas";

export function desktopOAuthRoutes(
  auth: ReturnType<typeof createAuth>,
  origin: string,
  providers: readonly string[],
) {
  const routes = new Hono();
  const desktop = desktopOAuth(auth, origin);

  routes.post("/desktop/start", async (c) => {
    const input = desktopStartSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success || !providers.includes(input.data.provider))
      return c.json({ error: "unavailable" }, 400);
    return desktop.start(c.req.raw, input.data);
  });

  routes.get("/callback/:provider", async (c, next) => {
    const provider = c.req.param("provider");
    if (!providers.includes(provider)) return next();
    const response = await desktop.redirect(provider, new URL(c.req.url).searchParams);
    return response ?? next();
  });

  routes.post("/desktop/exchange", async (c) => {
    const input = desktopExchangeSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_exchange" }, 400);
    return desktop.exchange(c.req.raw, input.data.ticket, input.data.verifier);
  });
  return routes;
}
