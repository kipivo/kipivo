import { Hono } from "hono";
import { z } from "zod";
import { dispatchExternalChannelEvent, ExternalChannelKindSchema } from "../channels/index.js";
import type { AuthService } from "../services/auth.service.js";

const DispatchChannelRequestSchema = z.object({
  target: z.object({
    kind: ExternalChannelKindSchema,
    webhookUrl: z.string().url(),
    chatId: z.string().min(1).optional(),
    authToken: z.string().min(1).optional(),
  }),
  event: z.unknown(),
});

export function createChannelRoutes(deps: {
  authService: AuthService;
  fetchImpl?: typeof fetch;
}): Hono {
  const { authService, fetchImpl } = deps;
  const routes = new Hono();

  routes.post("/dispatch", async (c) => {
    const resolved = await authService.resolveSessionFromRequest(c.req.raw);
    if (!resolved) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in required" }, 401);
    }

    const body = DispatchChannelRequestSchema.safeParse(await c.req.json());
    if (!body.success) {
      return c.json({ code: "INVALID_REQUEST", message: body.error.message }, 400);
    }

    try {
      const result = await dispatchExternalChannelEvent({
        target: body.data.target,
        rawEvent: body.data.event,
        ...(fetchImpl ? { fetchImpl } : {}),
      });
      return c.json(result, result.ok ? 200 : 502);
    } catch (err) {
      return c.json(
        {
          code: "ZERO_CONTENT_VIOLATION",
          message: err instanceof Error ? err.message : "Invalid zero-content channel event",
        },
        400,
      );
    }
  });

  return routes;
}
