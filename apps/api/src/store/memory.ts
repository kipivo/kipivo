import type { CloudDeviceSummary } from "@kipivo/auth";
import type { CloudApiStore, StoredPairingSessionRecord, StoredPushTokenRecord } from "./types.js";

export class InMemoryCloudApiStore implements CloudApiStore {
  readonly #devicesByUser = new Map<string, CloudDeviceSummary[]>();
  readonly #pairingsByCode = new Map<string, StoredPairingSessionRecord>();
  readonly #pushTokensByUser = new Map<string, StoredPushTokenRecord[]>();

  async listDevices(userId: string): Promise<CloudDeviceSummary[]> {
    return [...(this.#devicesByUser.get(userId) ?? [])];
  }

  async registerDevice(userId: string, device: CloudDeviceSummary): Promise<void> {
    const list = this.#devicesByUser.get(userId) ?? [];
    list.push(device);
    this.#devicesByUser.set(userId, list);
  }

  async revokeDevice(userId: string, deviceId: string, revokedAt: string): Promise<boolean> {
    const list = this.#devicesByUser.get(userId) ?? [];
    const found = list.find((item) => item.deviceId === deviceId);
    if (!found) return false;
    found.revokedAt = revokedAt;
    return true;
  }

  async createPairingSession(record: StoredPairingSessionRecord): Promise<void> {
    this.#pairingsByCode.set(record.pairingCode, { ...record });
  }

  async claimPairingSession(
    userId: string,
    pairingCode: string,
    claimedAt: string,
  ): Promise<StoredPairingSessionRecord | null> {
    const found = this.#pairingsByCode.get(pairingCode);
    if (!found || found.ownerUserId !== userId || found.claimedAt !== null) {
      return null;
    }
    if (Date.parse(found.expiresAt) < Date.parse(claimedAt)) {
      return null;
    }
    const updated: StoredPairingSessionRecord = { ...found, claimedAt };
    this.#pairingsByCode.set(pairingCode, updated);
    return updated;
  }

  async registerPushToken(record: StoredPushTokenRecord): Promise<void> {
    const list = this.#pushTokensByUser.get(record.ownerUserId) ?? [];
    const filtered = list.filter(
      (item) => !(item.deviceId === record.deviceId && item.platform === record.platform),
    );
    filtered.push({ ...record });
    this.#pushTokensByUser.set(record.ownerUserId, filtered);
  }

  async listPushTokens(userId: string): Promise<StoredPushTokenRecord[]> {
    return [...(this.#pushTokensByUser.get(userId) ?? [])];
  }

  async deletePushToken(userId: string, pushTokenId: string): Promise<boolean> {
    const list = this.#pushTokensByUser.get(userId) ?? [];
    const next = list.filter((item) => item.id !== pushTokenId);
    if (next.length === list.length) return false;
    this.#pushTokensByUser.set(userId, next);
    return true;
  }
}
