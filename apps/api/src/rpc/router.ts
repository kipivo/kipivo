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
      create: authed.pairing.create.handler(async ({ context, input }) => {
        const created = await context.deviceService.createPairingSession(context.session.user.id, {
          hostDeviceId: input.hostDeviceId,
          hostPublicKeyFingerprint: input.hostPublicKeyFingerprint,
          ...(input.ttlSeconds !== undefined ? { ttlSeconds: input.ttlSeconds } : {}),
        });
        if (!created) {
          throw new ORPCError("NOT_FOUND", {
            message: "Host device not found or revoked",
          });
        }
        return created;
      }),
      claim: authed.pairing.claim.handler(async ({ context, input }) => {
        const claimed = await context.deviceService.claimPairingSession(
          context.session.user.id,
          input.pairingCode,
        );
        if (!claimed || !claimed.claimedAt) {
          throw new ORPCError("NOT_FOUND", {
            message: "Pairing code invalid, expired, or already claimed",
          });
        }
        return {
          pairingCode: claimed.pairingCode,
          hostDeviceId: claimed.hostDeviceId,
          hostPublicKeyFingerprint: claimed.hostPublicKeyFingerprint,
          expiresAt: claimed.expiresAt,
          claimedAt: claimed.claimedAt,
        };
      }),
    },
    push: {
      list: authed.push.list.handler(async ({ context }) =>
        context.deviceService.listPushTokens(context.session.user.id),
      ),
      register: authed.push.register.handler(async ({ context, input }) => {
        const registered = await context.deviceService.registerPushToken(
          context.session.user.id,
          input,
        );
        if (!registered) {
          throw new ORPCError("NOT_FOUND", {
            message: "Device not found or revoked",
          });
        }
        return registered;
      }),
      delete: authed.push.delete.handler(async ({ context, input }) => {
        const deleted = await context.deviceService.deletePushToken(
          context.session.user.id,
          input.pushTokenId,
        );
        if (!deleted) {
          throw new ORPCError("NOT_FOUND", {
            message: "Push token not found",
          });
        }
        return { ok: true as const };
      }),
    },
  });
}
