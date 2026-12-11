import { oc } from "@orpc/contract";
import { EntityIdSchema, IsoTimestampSchema } from "@kipivo/protocol/domain";
import { z } from "zod";

export const CloudAuthSurfaceSchema = z.enum(["web", "desktop", "mobile", "cli"]);

export const CloudUserSchema = z.object({
  id: EntityIdSchema,
  email: z.string().email(),
  name: z.string().min(1),
  emailVerified: z.boolean(),
  createdAt: IsoTimestampSchema,
});

export const CloudSessionSchema = z.object({
  sessionId: EntityIdSchema,
  user: CloudUserSchema,
  expiresAt: IsoTimestampSchema,
});

export const CloudDeviceSchema = z.object({
  deviceId: EntityIdSchema,
  label: z.string().min(1),
  surface: CloudAuthSurfaceSchema,
  publicKeyFingerprint: z.string().min(1),
  lastSeenAt: IsoTimestampSchema.nullable(),
  revokedAt: IsoTimestampSchema.nullable(),
});

export const CloudPushPlatformSchema = z.enum(["ios", "android", "web"]);

export const CloudPushTokenSchema = z.object({
  id: EntityIdSchema,
  deviceId: EntityIdSchema,
  platform: CloudPushPlatformSchema,
  createdAt: IsoTimestampSchema,
});

export const CloudPairingClaimOutputSchema = z.object({
  pairingCode: z.string().min(6),
  hostDeviceId: EntityIdSchema,
  hostPublicKeyFingerprint: z.string().min(16),
  expiresAt: IsoTimestampSchema,
  claimedAt: IsoTimestampSchema,
});

export const apiContract = {
  health: oc.output(
    z.object({
      status: z.literal("ok"),
      service: z.literal("kipivo-cloud-api"),
      version: z.string(),
    }),
  ),
  auth: {
    session: oc.output(CloudSessionSchema.nullable()),
  },
  devices: {
    list: oc.output(z.array(CloudDeviceSchema)),
    register: oc
      .input(
        z.object({
          label: z.string().min(1).max(80),
          surface: CloudAuthSurfaceSchema,
          publicKeyFingerprint: z.string().min(16),
        }),
      )
      .output(CloudDeviceSchema),
    revoke: oc
      .input(z.object({ deviceId: EntityIdSchema }))
      .output(z.object({ ok: z.literal(true) })),
  },
  pairing: {
    create: oc
      .input(
        z.object({
          hostDeviceId: EntityIdSchema,
          hostPublicKeyFingerprint: z.string().min(16),
          ttlSeconds: z.number().int().min(30).max(600).optional(),
        }),
      )
      .output(
        z.object({
          pairingCode: z.string().min(6),
          expiresAt: IsoTimestampSchema,
        }),
      ),
    claim: oc
      .input(z.object({ pairingCode: z.string().min(6) }))
      .output(CloudPairingClaimOutputSchema),
  },
  push: {
    list: oc.output(z.array(CloudPushTokenSchema)),
    register: oc
      .input(
        z.object({
          deviceId: EntityIdSchema,
          platform: CloudPushPlatformSchema,
          token: z.string().min(8).max(4096),
        }),
      )
      .output(CloudPushTokenSchema),
    delete: oc
      .input(z.object({ pushTokenId: EntityIdSchema }))
      .output(z.object({ ok: z.literal(true) })),
  },
};

export type ApiContract = typeof apiContract;
