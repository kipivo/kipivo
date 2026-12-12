import type { CloudDeviceSummary, OAuthProvider } from "@kipivo/auth";
import type {
  CloudApiStore,
  StoredOAuthAccountRecord,
  StoredOAuthStateRecord,
  StoredPairingSessionRecord,
  StoredPushTokenRecord,
  StoredSessionRecord,
  StoredUserRecord,
} from "./types.js";

export class InMemoryCloudApiStore implements CloudApiStore {
  readonly #usersById = new Map<string, StoredUserRecord>();
  readonly #usersByEmail = new Map<string, StoredUserRecord>();
  readonly #oauthAccountsByKey = new Map<string, StoredOAuthAccountRecord>();
  readonly #oauthStatesByState = new Map<string, StoredOAuthStateRecord>();
  readonly #sessionsByTokenHash = new Map<string, StoredSessionRecord>();
  readonly #devicesByUser = new Map<string, CloudDeviceSummary[]>();
  readonly #pairingsByCode = new Map<string, StoredPairingSessionRecord>();
  readonly #pushTokensByUser = new Map<string, StoredPushTokenRecord[]>();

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

  async updateUserPasswordHash(userId: string, passwordHash: string): Promise<boolean> {
    const existing = this.#usersById.get(userId);
    if (!existing) return false;
    const updated: StoredUserRecord = { ...existing, passwordHash };
    this.#usersById.set(userId, updated);
    this.#usersByEmail.set(updated.email.toLowerCase(), updated);
    return true;
  }

  async markUserEmailVerified(userId: string): Promise<boolean> {
    const existing = this.#usersById.get(userId);
    if (!existing) return false;
    const updated: StoredUserRecord = { ...existing, emailVerified: true };
    this.#usersById.set(userId, updated);
    this.#usersByEmail.set(updated.email.toLowerCase(), updated);
    return true;
  }

  async findUserByOAuthAccount(
    provider: OAuthProvider,
    providerAccountId: string,
  ): Promise<StoredUserRecord | null> {
    const linked = this.#oauthAccountsByKey.get(`${provider}:${providerAccountId}`);
    if (!linked) return null;
    return this.#usersById.get(linked.userId) ?? null;
  }

  async linkOAuthAccount(record: StoredOAuthAccountRecord): Promise<void> {
    this.#oauthAccountsByKey.set(`${record.provider}:${record.providerAccountId}`, { ...record });
  }

  async createOAuthState(record: StoredOAuthStateRecord): Promise<void> {
    this.#oauthStatesByState.set(record.state, { ...record });
  }

  async consumeOAuthState(
    state: string,
    provider: OAuthProvider,
    nowIso: string,
  ): Promise<StoredOAuthStateRecord | null> {
    const found = this.#oauthStatesByState.get(state);
    if (!found || found.provider !== provider || found.consumedAt !== null) {
      return null;
    }
    if (Date.parse(found.expiresAt) < Date.parse(nowIso)) {
      this.#oauthStatesByState.delete(state);
      return null;
    }
    const consumed: StoredOAuthStateRecord = { ...found, consumedAt: nowIso };
    this.#oauthStatesByState.set(state, consumed);
    return consumed;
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
