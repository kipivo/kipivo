import { RelayEnvelopeSchema } from "@kipivo/link";
import { Hono } from "hono";
import type { StatelessRelayHub } from "../relay/hub.js";
import type { AuthService } from "../services/auth.service.js";
import type { DeviceService } from "../services/device.service.js";

const TEXT_ENCODER = new TextEncoder();

export function createRelayRoutes(deps: {
  authService: AuthService;
  deviceService: DeviceService;
  relayHub: StatelessRelayHub;
}): Hono {
  const { authService, deviceService, relayHub } = deps;
  const routes = new Hono();

  routes.get("/status/:deviceId", async (c) => {
    const resolved = await authService.resolveSessionFromRequest(c.req.raw);
    if (!resolved) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in required" }, 401);
    }
    const deviceId = c.req.param("deviceId");
    const device = await deviceService.findDevice(resolved.session.user.id, deviceId);
    if (!device || device.revokedAt !== null) {
      return c.json({ online: false, revoked: device?.revokedAt !== null }, 200);
    }
    return c.json(
      {
        online: relayHub.isOnline(resolved.session.user.id, deviceId),
        revoked: false,
      },
      200,
    );
  });

  routes.get("/stream/:deviceId", async (c) => {
    const resolved = await authService.resolveSessionFromRequest(c.req.raw);
    if (!resolved) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in required" }, 401);
    }
    const userId = resolved.session.user.id;
    const deviceId = c.req.param("deviceId");
    const device = await deviceService.findDevice(userId, deviceId);
    if (!device) {
      return c.json({ code: "DEVICE_NOT_FOUND", message: "Device not registered" }, 404);
    }
    if (device.revokedAt !== null) {
      return c.json({ code: "DEVICE_REVOKED", message: "Device has been revoked" }, 403);
    }

    let cleanup: (() => void) | null = null;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const safeClose = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          try {
            controller.close();
          } catch {
            // Stream may already be closed by consumer.
          }
        };

        controller.enqueue(TEXT_ENCODER.encode(`: connected ${deviceId}\n\n`));
        // A published Bot can be idle for hours. SSE comments keep proxy connections open.
        heartbeat = setInterval(() => {
          if (!closed && (controller.desiredSize ?? 0) > 0)
            controller.enqueue(TEXT_ENCODER.encode(": keepalive\n\n"));
        }, 20_000);
        heartbeat.unref?.();
        cleanup = relayHub.connect({
          userId,
          deviceId,
          onEnvelope(envelope) {
            if (closed) return;
            controller.enqueue(
              TEXT_ENCODER.encode(`event: envelope\ndata: ${JSON.stringify(envelope)}\n\n`),
            );
          },
          onDisconnect: safeClose,
        });

        c.req.raw.signal.addEventListener("abort", () => {
          cleanup?.();
          safeClose();
        });
      },
      cancel() {
        clearInterval(heartbeat);
        cleanup?.();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
        connection: "keep-alive",
      },
    });
  });

  routes.post("/send", async (c) => {
    const resolved = await authService.resolveSessionFromRequest(c.req.raw);
    if (!resolved) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in required" }, 401);
    }

    const parsed = RelayEnvelopeSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ ok: false, code: "INVALID_ENVELOPE", message: parsed.error.message }, 400);
    }

    const userId = resolved.session.user.id;
    const sender = await deviceService.findDevice(userId, parsed.data.fromDeviceId);
    if (!sender || sender.revokedAt !== null) {
      return c.json(
        {
          ok: false,
          code: "DEVICE_REVOKED",
          message: "Sender device is unknown or revoked",
        },
        403,
      );
    }

    const target = await deviceService.findDevice(userId, parsed.data.toDeviceId);
    if (!target || target.revokedAt !== null) {
      return c.json(
        {
          ok: false,
          code: "DEVICE_REVOKED",
          message: "Target device is unknown or revoked",
        },
        403,
      );
    }

    const result = relayHub.forward(userId, parsed.data);
    if (!result.ok) {
      const status =
        result.code === "PAYLOAD_TOO_LARGE" ? 413 : result.code === "HOST_OFFLINE" ? 409 : 400;
      return c.json(result, status);
    }

    return c.json(result, 200);
  });

  return routes;
}
