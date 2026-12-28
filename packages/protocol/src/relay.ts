import { z } from "zod";

export const relaySubprotocol = "kipivo-relay.v1";
export const relayTicketProtocolPrefix = "ticket.";
export const relayMaxPayloadBytes = 256 * 1024;
export const relayTicketTtlSeconds = 60;

export const relayRoleSchema = z.enum(["web", "daemon"]);
export type RelayRole = z.infer<typeof relayRoleSchema>;

const idSchema = z.uuid();
const deviceIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9._-]+$/);
const deviceNameSchema = z.string().trim().min(1).max(100);

export const relayTicketClaimsSchema = z
  .strictObject({
    v: z.literal(1),
    jti: idSchema,
    sub: z.string().min(1).max(256),
    role: relayRoleSchema,
    deviceId: deviceIdSchema.optional(),
    deviceName: deviceNameSchema.optional(),
    iat: z.int().nonnegative(),
    exp: z.int().positive(),
  })
  .refine((claims) => claims.exp > claims.iat, {
    message: "exp must be greater than iat",
  })
  .refine((claims) => claims.role !== "daemon" || Boolean(claims.deviceId), {
    message: "daemon tickets require deviceId",
  });
export type RelayTicketClaims = z.infer<typeof relayTicketClaimsSchema>;

export const relayDeviceSummarySchema = z.strictObject({
  deviceId: deviceIdSchema,
  deviceName: deviceNameSchema,
  connectedAt: z.int().nonnegative(),
});
export type RelayDeviceSummary = z.infer<typeof relayDeviceSummarySchema>;

export const relayClientMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ping") }),
  z.strictObject({ type: z.literal("list_devices") }),
  z.strictObject({
    type: z.literal("forward"),
    requestId: idSchema,
    deviceId: deviceIdSchema,
    payload: z.unknown(),
  }),
  z.strictObject({
    type: z.literal("reply"),
    requestId: idSchema,
    payload: z.unknown(),
  }),
  z.strictObject({
    type: z.literal("event"),
    event: z.string().min(1).max(128),
    payload: z.unknown(),
  }),
]);
export type RelayClientMessage = z.infer<typeof relayClientMessageSchema>;

export const RelayErrorCode = {
  InvalidMessage: "INVALID_MESSAGE",
  Forbidden: "FORBIDDEN",
  DeviceOffline: "DEVICE_OFFLINE",
  PayloadTooLarge: "PAYLOAD_TOO_LARGE",
  RateLimited: "RATE_LIMITED",
} as const;
export type RelayErrorCode = (typeof RelayErrorCode)[keyof typeof RelayErrorCode];

export const relayErrorCodeSchema = z.enum([
  RelayErrorCode.InvalidMessage,
  RelayErrorCode.Forbidden,
  RelayErrorCode.DeviceOffline,
  RelayErrorCode.PayloadTooLarge,
  RelayErrorCode.RateLimited,
]);

export const relayServerMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("ready"),
    userId: z.string().min(1),
    role: relayRoleSchema,
    deviceId: deviceIdSchema.optional(),
    devices: z.array(relayDeviceSummarySchema).optional(),
  }),
  z.strictObject({ type: z.literal("pong") }),
  z.strictObject({
    type: z.literal("devices"),
    devices: z.array(relayDeviceSummarySchema),
  }),
  z.strictObject({
    type: z.literal("forward"),
    requestId: idSchema,
    fromClientId: z.string().min(1),
    payload: z.unknown(),
  }),
  z.strictObject({
    type: z.literal("reply"),
    requestId: idSchema,
    deviceId: deviceIdSchema,
    payload: z.unknown(),
  }),
  z.strictObject({
    type: z.literal("event"),
    deviceId: deviceIdSchema,
    event: z.string().min(1).max(128),
    payload: z.unknown(),
  }),
  z.strictObject({
    type: z.literal("error"),
    code: relayErrorCodeSchema,
    requestId: idSchema.optional(),
  }),
]);
export type RelayServerMessage = z.infer<typeof relayServerMessageSchema>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(encoded: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  const padded =
    encoded.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((encoded.length + 3) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string, usage: "sign" | "verify") {
  if (secret.trim().length < 32) {
    throw new Error("Relay ticket secret must be at least 32 characters.");
  }
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

export async function signRelayTicket(claims: RelayTicketClaims, secret: string): Promise<string> {
  const valid = relayTicketClaimsSchema.parse(claims);
  const body = toBase64Url(encoder.encode(JSON.stringify(valid)));
  const key = await importHmacKey(secret, "sign");
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  return `${body}.${toBase64Url(signature)}`;
}

export async function verifyRelayTicket(
  token: string,
  secret: string,
  nowMs = Date.now(),
): Promise<RelayTicketClaims | null> {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
  const body = token.slice(0, dot);
  const sigEncoded = token.slice(dot + 1);
  const signature = fromBase64Url(sigEncoded);
  const bodyBytes = fromBase64Url(body);
  if (!signature || !bodyBytes) return null;

  const key = await importHmacKey(secret, "verify");
  const verified = await crypto.subtle.verify("HMAC", key, signature, encoder.encode(body));
  if (!verified) return null;

  let json: unknown;
  try {
    json = JSON.parse(decoder.decode(bodyBytes));
  } catch {
    return null;
  }
  const parsed = relayTicketClaimsSchema.safeParse(json);
  if (!parsed.success) return null;

  const nowSeconds = Math.floor(nowMs / 1000);
  if (parsed.data.exp <= nowSeconds) return null;
  return parsed.data;
}
