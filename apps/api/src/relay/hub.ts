import {
  estimateBase64DecodedBytes,
  MAX_RELAY_ENVELOPE_BYTES,
  type RelayEnvelope,
  type RelayForwardResult,
} from "@kipivo/link";

export interface RelayListenerHandle {
  userId: string;
  deviceId: string;
  onEnvelope: (envelope: RelayEnvelope) => void;
  onDisconnect?: () => void;
}

export interface StatelessRelayHubOptions {
  nowIso?: () => string;
  onForwarded?: (envelope: RelayEnvelope) => void;
}

/**
 * Zero-knowledge, stateless ciphertext relay hub (ADR-003).
 * - Never decrypts or inspects ciphertext payloads.
 * - Never queues commands for offline devices; returns HOST_OFFLINE immediately.
 * - Immediately severs active connections when a device is revoked.
 */
export class StatelessRelayHub {
  readonly #listeners = new Map<string, RelayListenerHandle>();
  readonly #nowIso: () => string;
  readonly #onForwarded?: (envelope: RelayEnvelope) => void;

  constructor(options: StatelessRelayHubOptions = {}) {
    this.#nowIso = options.nowIso ?? (() => new Date().toISOString());
    if (options.onForwarded) {
      this.#onForwarded = options.onForwarded;
    }
  }

  connect(handle: RelayListenerHandle): () => void {
    const key = this.#key(handle.userId, handle.deviceId);
    const existing = this.#listeners.get(key);
    if (existing) {
      existing.onDisconnect?.();
    }
    this.#listeners.set(key, handle);

    return () => {
      if (this.#listeners.get(key) === handle) {
        this.#listeners.delete(key);
      }
    };
  }

  isOnline(userId: string, deviceId: string): boolean {
    return this.#listeners.has(this.#key(userId, deviceId));
  }

  disconnectDevice(userId: string, deviceId: string): boolean {
    const key = this.#key(userId, deviceId);
    const existing = this.#listeners.get(key);
    if (!existing) return false;
    this.#listeners.delete(key);
    existing.onDisconnect?.();
    return true;
  }

  forward(userId: string, envelope: RelayEnvelope): RelayForwardResult {
    const byteLength = estimateBase64DecodedBytes(envelope.ciphertextBase64);
    if (byteLength > MAX_RELAY_ENVELOPE_BYTES) {
      return {
        ok: false,
        code: "PAYLOAD_TOO_LARGE",
        message: `Relay envelope exceeds ${MAX_RELAY_ENVELOPE_BYTES} bytes`,
      };
    }

    const target = this.#listeners.get(this.#key(userId, envelope.toDeviceId));
    if (!target) {
      return {
        ok: false,
        code: "HOST_OFFLINE",
        message: `Target device ${envelope.toDeviceId} is offline; relay does not queue offline commands`,
      };
    }

    this.#onForwarded?.(envelope);
    target.onEnvelope(envelope);

    return {
      ok: true,
      envelopeId: envelope.envelopeId,
      deliveredAt: this.#nowIso(),
    };
  }

  #key(userId: string, deviceId: string): string {
    return `${userId}::${deviceId}`;
  }
}
