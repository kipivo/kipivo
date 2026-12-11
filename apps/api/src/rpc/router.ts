import { ORPCError } from "@orpc/server";
import { authed, pub } from "./base.js";

export function createApiRpcRouter() {
  return pub.router({
    health: pub.health.handler(({ context }) => ({
      status: "ok" as const,
      service: "kipivo-cloud-api" as const,
      version: context.apiVersion,
    })),
    auth: {
      session: pub.auth.session.handler(({ context }) => context.session),
    },
    devices: {
      list: pub.devices.list.handler(async ({ context }) => {
        if (!context.session) return [];
        return context.deviceService.listDevices(context.session.user.id);
      }),
      register: authed.devices.register.handler(async ({ context, input }) =>
        context.deviceService.registerDevice(context.session.user.id, input),
      ),
      revoke: authed.devices.revoke.handler(async ({ context, input }) => {
        const revoked = await context.deviceService.revokeDevice(
          context.session.user.id,
          input.deviceId,
        );
        if (!revoked) {
          throw new ORPCError("NOT_FOUND", {
            message: "Device not found",
          });
        }
        return { ok: true as const };
      }),
    },
    pairing: {
      create: authed.pairing.create.handler(({ context, input }) =>
        context.deviceService.createPairingCode(input.ttlSeconds),
      ),
    },
  });
}
