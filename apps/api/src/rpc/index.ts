import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import type { AuthService } from "../services/auth.service.js";
import type { DeviceService } from "../services/device.service.js";
import { createApiRpcRouter } from "./router.js";

export function createRpcRoutes(deps: {
  authService: AuthService;
  deviceService: DeviceService;
  apiVersion: string;
}): Hono {
  const { authService, deviceService, apiVersion } = deps;
  const rpcHandler = new RPCHandler(createApiRpcRouter());
  const routes = new Hono();

  routes.all("/*", async (c) => {
    const resolved = await authService.resolveSessionFromRequest(c.req.raw);
    const { matched, response } = await rpcHandler.handle(c.req.raw, {
      prefix: "/rpc",
      context: {
        session: resolved?.session ?? null,
        deviceService,
        apiVersion,
      },
    });
    if (matched) return response;
    return c.json({ error: "Not Found" }, 404);
  });

  return routes;
}
