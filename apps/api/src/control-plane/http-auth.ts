import type { Hono } from "hono";
import { cors } from "hono/cors";
import { ORPCError } from "@orpc/server";
import { authPath, handleAuthRequest } from "../auth/auth";
import { mountNativeAuth } from "../auth/desktop-auth";
import { mountDevicePage } from "../auth/device-page";
import { rejectFrozenCredential } from "../auth/frozen";
import { mountMcp } from "../mcp-server/routes";
import type { ServerOptions } from "./options";
import { limitedAuthPaths, limitResponse } from "./rate-limit";
import type { ControlPlaneServices } from "./services";

function mountDesktopCors(app: Hono, origin: string, production: boolean) {
  const desktopOrigins = new Set([
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
  ]);
  if (!production) desktopOrigins.add("http://127.0.0.1:1420");
  const desktopCors = cors({
    origin: (requestOrigin) => (desktopOrigins.has(requestOrigin) ? requestOrigin : undefined),
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Authorization", "Content-Type", "X-Kipivo-Filename", "traceparent"],
    exposeHeaders: ["Content-Disposition", "X-Kipivo-SHA256"],
    maxAge: 600,
  });
  for (const path of ["/rpc/*", "/sse", "/api/files/*", "/api/workspaces/*", "/api/diagnostics"]) {
    app.use(path, async (c, next) => {
      const requestOrigin = c.req.header("origin");
      if (!requestOrigin || requestOrigin === origin) return next();
      if (!desktopOrigins.has(requestOrigin)) throw new ORPCError("FORBIDDEN");
      if (c.req.method !== "OPTIONS" && (c.req.header("cookie") || !c.req.header("authorization")))
        throw new ORPCError("UNAUTHORIZED");
      return desktopCors(c, next);
    });
  }
}

export function mountAuthRoutes(
  app: Hono,
  options: ServerOptions,
  services: ControlPlaneServices,
  origin: string,
  production: boolean,
) {
  const { db } = options;
  const { auth, limiter } = services;
  app.get(`${authPath}/device`, (c) => c.notFound());
  app.on(["GET", "POST"], `${authPath}/*`, async (c) => {
    if (
      c.req.method === "POST" &&
      limitedAuthPaths.has(c.req.path.slice(authPath.length + 1).replace(/\/+$/, ""))
    ) {
      const retry = await limiter.check("auth", c.req.header("x-kipivo-client-ip") ?? "unknown");
      if (retry) return limitResponse(retry);
    }
    await rejectFrozenCredential(auth, c.req.raw.headers);
    return handleAuthRequest(auth, c.req.raw);
  });
  mountMcp(app, auth, services.botServices, origin, limiter);
  mountDevicePage(app, auth, options.auth);
  mountNativeAuth(app, db, auth, origin, "desktop");
  mountNativeAuth(app, db, auth, origin, "mobile");
  mountDesktopCors(app, origin, production);
}
