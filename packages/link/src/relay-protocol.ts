import { EntityIdSchema, IsoTimestampSchema } from "@kipivo/protocol/domain";
import { z } from "zod";

export const MAX_RELAY_ENVELOPE_BYTES = 256 * 1024;

export const RelayPhaseSchema = z.enum(["xx_m1", "xx_m2", "xx_m3", "ik_m1", "ik_m2", "transport"]);
export type RelayPhase = z.infer<typeof RelayPhaseSchema>;

/**
 * Stateless ciphertext relay envelope.
 * The relay only routes by fromDeviceId / toDeviceId / sessionId and NEVER inspects or persists business payloads.
 */
export const RelayEnvelopeSchema = z.object({
  v: z.literal(1),
  envelopeId: EntityIdSchema,
  fromDeviceId: EntityIdSchema,
  toDeviceId: EntityIdSchema,
  sessionId: EntityIdSchema,
  phase: RelayPhaseSchema,
  sentAt: IsoTimestampSchema,
  ciphertextBase64: z.string().min(1),
});
export type RelayEnvelope = z.infer<typeof RelayEnvelopeSchema>;

export const RelayForwardResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    envelopeId: EntityIdSchema,
    deliveredAt: IsoTimestampSchema,
  }),
  z.object({
    ok: z.literal(false),
    code: z.enum([
      "HOST_OFFLINE",
      "DEVICE_REVOKED",
      "UNAUTHORIZED",
      "PAYLOAD_TOO_LARGE",
      "INVALID_ENVELOPE",
    ]),
    message: z.string(),
  }),
]);
export type RelayForwardResult = z.infer<typeof RelayForwardResultSchema>;

export function estimateBase64DecodedBytes(encoded: string): number {
  const trimmed = encoded.trim();
  const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding);
}
