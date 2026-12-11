import type { CloudDeviceSummary } from "@kipivo/auth";
import type { CloudApiStore, StoredSessionRecord, StoredUserRecord } from "./types.js";

export class InMemoryCloudApiStore implements CloudApiStore {
  readonly #usersById = new Map<string, StoredUserRecord>();
  readonly #usersByEmail = new Map<string, StoredUserRecord>();
  readonly #sessionsByTokenHash = new Map<string, StoredSessionRecord>();
  readonly #devicesByUser = new Map<string, CloudDeviceSummary[]>();

  async findUserByEmail(email: string): Promise<StoredUserRecord | null> {
    return this.#usersByEmail.get(email.toLowerCase()) ?? null;
  }

  async findUserById(userId: string): Promise<StoredUserRecord | null> {
    return this.#usersById.get(userId) ?? null;
  }

  async createUser(user: StoredUserRecord): Promise<void> {
    this.#usersById.set(user.id, user);
    this.#usersByEmail.set(user.email.toLowerCase(), user);
  }

  async createSession(session: StoredSessionRecord): Promise<void> {
    this.#sessionsByTokenHash.set(session.tokenHash, session);
  }

  async findSessionByTokenHash(tokenHash: string): Promise<StoredSessionRecord | null> {
    return this.#sessionsByTokenHash.get(tokenHash) ?? null;
  }

  async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    this.#sessionsByTokenHash.delete(tokenHash);
  }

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
}
