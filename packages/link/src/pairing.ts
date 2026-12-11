import { CapabilitySchema, type Capability } from "@kipivo/protocol/client";
import { EntityIdSchema, IsoTimestampSchema } from "@kipivo/protocol/domain";
import { z } from "zod";
import { fromBase64, toBase64 } from "./crypto.js";

export const PairingTicketPayloadSchema = z.object({
  v: z.literal(1),
  hostId: EntityIdSchema,
  hostLabel: z.string().min(1).max(80),
  hostStaticPublicKeyBase64: z.string().min(32),
  hostFingerprint: z.string().min(16),
  pairingCode: z.string().min(6),
  relayUrl: z.string().url(),
  expiresAt: IsoTimestampSchema,
});
export type PairingTicketPayload = z.infer<typeof PairingTicketPayloadSchema>;

export function encodePairingUri(ticket: PairingTicketPayload): string {
  const validated = PairingTicketPayloadSchema.parse(ticket);
  const encoded = toBase64(new TextEncoder().encode(JSON.stringify(validated)));
  return `kipivo://pair?ticket=${encodeURIComponent(encoded)}`;
}

export function decodePairingUri(uri: string): PairingTicketPayload {
  const parsedUrl = new URL(uri);
  if (parsedUrl.protocol !== "kipivo:" || parsedUrl.hostname !== "pair") {
    throw new Error(`Invalid Kipivo pairing URI: ${uri}`);
  }
  const encoded = parsedUrl.searchParams.get("ticket");
  if (!encoded) {
    throw new Error("Missing ticket query parameter in pairing URI");
  }
  const rawJson = new TextDecoder().decode(fromBase64(encoded));
  return PairingTicketPayloadSchema.parse(JSON.parse(rawJson));
}

export const AuthorizedPeerSchema = z.object({
  deviceId: EntityIdSchema,
  label: z.string().min(1).max(80),
  surface: z.enum(["desktop", "mobile", "cli"]),
  staticPublicKeyBase64: z.string().min(32),
  fingerprint: z.string().min(16),
  scopes: z.array(CapabilitySchema),
  pairedAt: IsoTimestampSchema,
  revokedAt: IsoTimestampSchema.nullable(),
});
export type AuthorizedPeerRecord = z.infer<typeof AuthorizedPeerSchema>;

export type PeerRevocationListener = (deviceId: string, revokedAt: string) => void;

export class PeerAuthorizationRegistry {
  readonly #byDeviceId = new Map<string, AuthorizedPeerRecord>();
  readonly #byFingerprint = new Map<string, AuthorizedPeerRecord>();
  readonly #revocationListeners = new Set<PeerRevocationListener>();

  authorize(record: AuthorizedPeerRecord): AuthorizedPeerRecord {
    const parsed = AuthorizedPeerSchema.parse(record);
    this.#byDeviceId.set(parsed.deviceId, parsed);
    this.#byFingerprint.set(parsed.fingerprint, parsed);
    return parsed;
  }

  getByDeviceId(deviceId: string): AuthorizedPeerRecord | null {
    return this.#byDeviceId.get(deviceId) ?? null;
  }

  getByFingerprint(fingerprint: string): AuthorizedPeerRecord | null {
    return this.#byFingerprint.get(fingerprint) ?? null;
  }

  isAuthorizedFingerprint(fingerprint: string): {
    allowed: boolean;
    peer: AuthorizedPeerRecord | null;
    reason?: "UNKNOWN_PEER" | "DEVICE_REVOKED";
  } {
    const peer = this.#byFingerprint.get(fingerprint) ?? null;
    if (!peer) {
      return { allowed: false, peer: null, reason: "UNKNOWN_PEER" };
    }
    if (peer.revokedAt !== null) {
      return { allowed: false, peer, reason: "DEVICE_REVOKED" };
    }
    return { allowed: true, peer };
  }

  hasScope(deviceId: string, scope: Capability): boolean {
    const peer = this.#byDeviceId.get(deviceId);
    if (!peer || peer.revokedAt !== null) return false;
    return peer.scopes.includes(scope);
  }

  revoke(deviceId: string, revokedAt: string = new Date().toISOString()): boolean {
    const peer = this.#byDeviceId.get(deviceId);
    if (!peer) return false;
    const updated: AuthorizedPeerRecord = { ...peer, revokedAt };
    this.#byDeviceId.set(deviceId, updated);
    this.#byFingerprint.set(updated.fingerprint, updated);
    for (const listener of this.#revocationListeners) {
      listener(deviceId, revokedAt);
    }
    return true;
  }

  listPeers(): AuthorizedPeerRecord[] {
    return [...this.#byDeviceId.values()];
  }

  onRevoked(listener: PeerRevocationListener): () => void {
    this.#revocationListeners.add(listener);
    return () => {
      this.#revocationListeners.delete(listener);
    };
  }
}
