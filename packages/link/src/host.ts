import {
  type AuthorizedPeerRecord,
  encodePairingUri,
  type PairingTicketPayload,
  PeerAuthorizationRegistry,
} from "./pairing.js";
import { fromBase64, generateStaticKeyPair, type StaticKeyPair, toBase64 } from "./crypto.js";
import { handleEncryptedRpcCiphertext } from "./rpc-tunnel.js";
import { NoiseIKResponder, NoiseSession, NoiseXXResponder } from "./noise.js";
import type { RelayEnvelope } from "./relay-protocol.js";
import type { Capability } from "@kipivo/protocol/client";

export interface HostLinkConnectorOptions {
  hostId: string;
  hostLabel: string;
  hostDeviceId: string;
  relayUrl: string;
  staticKeys?: StaticKeyPair;
  dispatchLocalRequest: (req: Request) => Promise<Response>;
  nowMs?: () => number;
}

interface PendingPairing {
  pairingCode: string;
  expiresAtMs: number;
  scopes: Capability[];
  surface: "desktop" | "mobile" | "cli";
}

interface ActivePeerSession {
  sessionId: string;
  deviceId: string;
  session: NoiseSession;
}

const DEFAULT_REMOTE_SCOPES: Capability[] = [
  "task:read",
  "task:create",
  "run:cancel",
  "run:steer",
  "approval:respond",
  "pty:read",
];

/**
 * Host-side Kipivo Link connector for authenticated local RPC dispatch.
 * Handles Noise XX QR pairing, Noise IK 1-RTT sessions, instant local device revocation,
 * and decrypted ch=0 CONTROL oRPC dispatch to the local Core server.
 */
export class HostLinkConnector {
  readonly peers = new PeerAuthorizationRegistry();
  readonly #hostId: string;
  readonly #hostLabel: string;
  readonly #hostDeviceId: string;
  readonly #relayUrl: string;
  readonly #staticKeys: StaticKeyPair;
  readonly #dispatchLocalRequest: (req: Request) => Promise<Response>;
  readonly #nowMs: () => number;

  readonly #pendingPairings = new Map<string, PendingPairing>();
  readonly #xxResponders = new Map<
    string,
    { responder: NoiseXXResponder; pairing: PendingPairing }
  >();
  readonly #activeSessions = new Map<string, ActivePeerSession>();

  private constructor(options: HostLinkConnectorOptions & { staticKeys: StaticKeyPair }) {
    this.#hostId = options.hostId;
    this.#hostLabel = options.hostLabel;
    this.#hostDeviceId = options.hostDeviceId;
    this.#relayUrl = options.relayUrl;
    this.#staticKeys = options.staticKeys;
    this.#dispatchLocalRequest = options.dispatchLocalRequest;
    this.#nowMs = options.nowMs ?? (() => Date.now());

    // Instant local revocation: close every active NoiseSession for a revoked device immediately.
    this.peers.onRevoked((deviceId) => {
      for (const [sessionId, entry] of this.#activeSessions.entries()) {
        if (entry.deviceId === deviceId) {
          entry.session.close();
          this.#activeSessions.delete(sessionId);
        }
      }
    });
  }

  static async create(options: HostLinkConnectorOptions): Promise<HostLinkConnector> {
    const staticKeys = options.staticKeys ?? (await generateStaticKeyPair());
    return new HostLinkConnector({ ...options, staticKeys });
  }

  get staticKeys(): StaticKeyPair {
    return this.#staticKeys;
  }

  get hostDeviceId(): string {
    return this.#hostDeviceId;
  }

  createPairingTicket(options?: {
    ttlSeconds?: number;
    scopes?: Capability[];
    surface?: "desktop" | "mobile" | "cli";
  }): { ticket: PairingTicketPayload; uri: string } {
    const ttlSeconds = options?.ttlSeconds ?? 300;
    const pairingCode = crypto.randomUUID().replaceAll("-", "").toUpperCase();
    const expiresAtMs = this.#nowMs() + ttlSeconds * 1000;
    const ticket: PairingTicketPayload = {
      v: 1,
      hostId: this.#hostId,
      hostLabel: this.#hostLabel,
      hostStaticPublicKeyBase64: this.#staticKeys.publicKeyBase64,
      hostFingerprint: this.#staticKeys.fingerprint,
      pairingCode,
      relayUrl: this.#relayUrl,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
    this.#pendingPairings.set(pairingCode, {
      pairingCode,
      expiresAtMs,
      scopes: options?.scopes ?? [...DEFAULT_REMOTE_SCOPES],
      surface: options?.surface ?? "mobile",
    });
    return { ticket, uri: encodePairingUri(ticket) };
  }

  revokePeer(deviceId: string): boolean {
    return this.peers.revoke(deviceId, new Date(this.#nowMs()).toISOString());
  }

  closeSession(sessionId: string) {
    this.#activeSessions.get(sessionId)?.session.close();
    this.#activeSessions.delete(sessionId);
  }

  getActiveSession(sessionId: string): NoiseSession | null {
    return this.#activeSessions.get(sessionId)?.session ?? null;
  }

  /**
   * Processes a single incoming ciphertext RelayEnvelope from the stateless cloud relay.
   * Returns an optional outbound ciphertext RelayEnvelope to send back to the remote peer.
   */
  async handleRelayEnvelope(envelope: RelayEnvelope): Promise<{
    reply: RelayEnvelope | null;
    pairedPeer?: AuthorizedPeerRecord;
    sasCode?: string;
  }> {
    if (envelope.toDeviceId !== this.#hostDeviceId) throw new Error("WRONG_DESTINATION");
    const bytes = fromBase64(envelope.ciphertextBase64);

    if (envelope.phase === "xx_m1") {
      const responder = new NoiseXXResponder(this.#staticKeys);
      const codeBytes = await responder.readMessage1(bytes);
      const pairingCode = new TextDecoder().decode(codeBytes).trim();
      const pending = this.#pendingPairings.get(pairingCode);
      if (!pending || pending.expiresAtMs < this.#nowMs()) {
        throw new Error("INVALID_OR_EXPIRED_PAIRING_CODE");
      }
      this.#pendingPairings.delete(pairingCode);
      const m2 = await responder.writeMessage2();
      this.#xxResponders.set(envelope.sessionId, { responder, pairing: pending });
      return {
        reply: this.#wrapReply(envelope, "xx_m2", m2),
      };
    }

    if (envelope.phase === "xx_m3") {
      const entry = this.#xxResponders.get(envelope.sessionId);
      if (!entry) {
        throw new Error("UNKNOWN_PAIRING_SESSION");
      }
      this.#xxResponders.delete(envelope.sessionId);
      const completed = await entry.responder.readMessage3(bytes);
      const label =
        new TextDecoder().decode(completed.remotePayload).trim() || envelope.fromDeviceId;
      const peer = this.peers.authorize({
        deviceId: envelope.fromDeviceId,
        label,
        surface: entry.pairing.surface,
        staticPublicKeyBase64: completed.remoteStaticPublicKeyBase64,
        fingerprint: completed.remoteFingerprint,
        scopes: entry.pairing.scopes,
        pairedAt: new Date(this.#nowMs()).toISOString(),
        revokedAt: null,
      });
      this.#activeSessions.set(envelope.sessionId, {
        sessionId: envelope.sessionId,
        deviceId: peer.deviceId,
        session: completed.session,
      });
      return {
        reply: null,
        pairedPeer: peer,
        sasCode: completed.sasCode,
      };
    }

    if (envelope.phase === "ik_m1") {
      const responder = new NoiseIKResponder(this.#staticKeys);
      const peerInfo = await responder.readMessage1(bytes);
      const check = this.peers.isAuthorizedFingerprint(peerInfo.remoteFingerprint);
      if (!check.allowed || !check.peer || check.peer.deviceId !== envelope.fromDeviceId) {
        throw new Error(check.reason ?? "UNAUTHORIZED_PEER");
      }
      const { message: m2, completed } = await responder.writeMessage2();
      this.#activeSessions.set(envelope.sessionId, {
        sessionId: envelope.sessionId,
        deviceId: check.peer.deviceId,
        session: completed.session,
      });
      return {
        reply: this.#wrapReply(envelope, "ik_m2", m2),
        sasCode: completed.sasCode,
      };
    }

    if (envelope.phase === "transport") {
      const active = this.#activeSessions.get(envelope.sessionId);
      if (!active || active.deviceId !== envelope.fromDeviceId || active.session.closed) {
        throw new Error("SESSION_CLOSED_OR_UNKNOWN");
      }
      const peer = this.peers.getByDeviceId(active.deviceId);
      if (!peer || peer.revokedAt !== null) {
        active.session.close();
        this.#activeSessions.delete(envelope.sessionId);
        throw new Error("DEVICE_REVOKED");
      }
      const replyCiphertext = await handleEncryptedRpcCiphertext({
        session: active.session,
        ciphertext: bytes,
        dispatchLocalRequest: this.#dispatchLocalRequest,
      });
      return {
        reply: this.#wrapReply(envelope, "transport", replyCiphertext),
      };
    }

    throw new Error(`Unsupported relay phase on host: ${envelope.phase}`);
  }

  #wrapReply(
    incoming: RelayEnvelope,
    phase: RelayEnvelope["phase"],
    ciphertext: Uint8Array,
  ): RelayEnvelope {
    return {
      v: 1,
      envelopeId: `env_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
      fromDeviceId: this.#hostDeviceId,
      toDeviceId: incoming.fromDeviceId,
      sessionId: incoming.sessionId,
      phase,
      sentAt: new Date(this.#nowMs()).toISOString(),
      ciphertextBase64: toBase64(ciphertext),
    };
  }
}
