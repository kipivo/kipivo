import type { AuthClientSurface, CloudDeviceSummary } from "@kipivo/auth";
import { generateEntityId, generatePairingCode } from "../lib/crypto.js";
import type {
  CloudApiStore,
  StoredPairingSessionRecord,
  StoredPushTokenRecord,
} from "../store/types.js";

export interface RegisterDeviceInput {
  label: string;
  surface: AuthClientSurface;
  publicKeyFingerprint: string;
}

export interface CreatePairingSessionInput {
  hostDeviceId: string;
  hostPublicKeyFingerprint: string;
  ttlSeconds?: number;
}

export interface RegisterPushTokenInput {
  deviceId: string;
  platform: "ios" | "android" | "web";
  token: string;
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

  async createPairingSession(
    userId: string,
    input: CreatePairingSessionInput,
  ): Promise<{ pairingCode: string; expiresAt: string } | null> {
    const host = await this.findDevice(userId, input.hostDeviceId);
    if (!host || host.revokedAt !== null) {
      return null;
    }
    const ttlSeconds = input.ttlSeconds ?? 300;
    const pairingCode = generatePairingCode();
    const expiresAt = new Date(this.#nowMs() + ttlSeconds * 1000).toISOString();
    await this.#store.createPairingSession({
      pairingCode,
      ownerUserId: userId,
      hostDeviceId: input.hostDeviceId,
      hostPublicKeyFingerprint: input.hostPublicKeyFingerprint,
      expiresAt,
      claimedAt: null,
    });
    return { pairingCode, expiresAt };
  }

  async claimPairingSession(
    userId: string,
    pairingCode: string,
  ): Promise<StoredPairingSessionRecord | null> {
    return this.#store.claimPairingSession(
      userId,
      pairingCode,
      new Date(this.#nowMs()).toISOString(),
    );
  }

  async registerPushToken(
    userId: string,
    input: RegisterPushTokenInput,
  ): Promise<Omit<StoredPushTokenRecord, "ownerUserId" | "token"> | null> {
    const device = await this.findDevice(userId, input.deviceId);
    if (!device || device.revokedAt !== null) {
      return null;
    }
    const record: StoredPushTokenRecord = {
      id: generateEntityId("psh"),
      ownerUserId: userId,
      deviceId: input.deviceId,
      platform: input.platform,
      token: input.token,
      createdAt: new Date(this.#nowMs()).toISOString(),
    };
    await this.#store.registerPushToken(record);
    return {
      id: record.id,
      deviceId: record.deviceId,
      platform: record.platform,
      createdAt: record.createdAt,
    };
  }

  async listPushTokens(
    userId: string,
  ): Promise<Array<Omit<StoredPushTokenRecord, "ownerUserId" | "token">>> {
    const rows = await this.#store.listPushTokens(userId);
    return rows.map((row) => ({
      id: row.id,
      deviceId: row.deviceId,
      platform: row.platform,
      createdAt: row.createdAt,
    }));
  }

  async deletePushToken(userId: string, pushTokenId: string): Promise<boolean> {
    return this.#store.deletePushToken(userId, pushTokenId);
  }
}
