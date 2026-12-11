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

  constructor(deps: { store: CloudApiStore; nowMs: () => number }) {
    this.#store = deps.store;
    this.#nowMs = deps.nowMs;
  }

  async listDevices(userId: string): Promise<CloudDeviceSummary[]> {
    return this.#store.listDevices(userId);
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
    return this.#store.revokeDevice(userId, deviceId, new Date(this.#nowMs()).toISOString());
  }

  createPairingCode(ttlSeconds = 300): { pairingCode: string; expiresAt: string } {
    return {
      pairingCode: generatePairingCode(),
      expiresAt: new Date(this.#nowMs() + ttlSeconds * 1000).toISOString(),
    };
  }
}
