import type { AuthClientSurface, CloudDeviceSummary } from "@kipivo/auth";
import { generateEntityId, generatePairingCode } from "../lib/crypto.js";
import type { CloudApiStore } from "../store/types.js";

export interface RegisterDeviceInput {
  label: string;
  surface: AuthClientSurface;
  publicKeyFingerprint: string;
}

export class DeviceService {
  readonly #store: CloudApiStore;
  readonly #nowMs: () => number;
  readonly #onRevoked?: (userId: string, deviceId: string) => void;

  constructor(deps: {
    store: CloudApiStore;
    nowMs: () => number;
    onRevoked?: (userId: string, deviceId: string) => void;
  }) {
    this.#store = deps.store;
    this.#nowMs = deps.nowMs;
    if (deps.onRevoked) {
      this.#onRevoked = deps.onRevoked;
    }
  }

  async listDevices(userId: string): Promise<CloudDeviceSummary[]> {
    return this.#store.listDevices(userId);
  }

  async findDevice(userId: string, deviceId: string): Promise<CloudDeviceSummary | null> {
    const list = await this.#store.listDevices(userId);
    return list.find((item) => item.deviceId === deviceId) ?? null;
  }

  async registerDevice(userId: string, input: RegisterDeviceInput): Promise<CloudDeviceSummary> {
    const device: CloudDeviceSummary = {
      deviceId: generateEntityId("dev"),
      label: input.label,
      surface: input.surface,
      publicKeyFingerprint: input.publicKeyFingerprint,
      lastSeenAt: new Date(this.#nowMs()).toISOString(),
      revokedAt: null,
    };
    await this.#store.registerDevice(userId, device);
    return device;
  }

  async revokeDevice(userId: string, deviceId: string): Promise<boolean> {
    const revoked = await this.#store.revokeDevice(
      userId,
      deviceId,
      new Date(this.#nowMs()).toISOString(),
    );
    if (revoked) {
      this.#onRevoked?.(userId, deviceId);
    }
    return revoked;
  }

  createPairingCode(ttlSeconds = 300): { pairingCode: string; expiresAt: string } {
    return {
      pairingCode: generatePairingCode(),
      expiresAt: new Date(this.#nowMs() + ttlSeconds * 1000).toISOString(),
    };
  }
}
