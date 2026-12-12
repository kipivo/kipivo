import { randomBytes } from "node:crypto";
import {
  NativeAuthExchangeInputSchema,
  toBase64Url,
  type AuthClientSurface,
  type CloudDeviceSummary,
  type NativeAuthExchangeInput,
  type OAuthProvider,
} from "@kipivo/auth";
import {
  verifyPkceS256,
  type IssuedNativeAuthCode,
  type NativeAuthCodeStore,
} from "@kipivo/auth/server";
import {
  devices,
  nativeAuthCodes,
  oauthAccounts,
  oauthStates,
  pairingSessions,
  pushTokens,
  sessions,
  users,
  type CloudDatabase,
} from "@kipivo/db";
import { whereAll } from "@voidmix/drizzle";
import {
  createPgRepository,
  pgDeleteWhere,
  pgUpdateMany,
  type PgRepository,
} from "@voidmix/drizzle/pg/query";
import { asc, eq, gt, isNull } from "drizzle-orm";
import type {
  CloudApiStore,
  StoredOAuthAccountRecord,
  StoredOAuthStateRecord,
  StoredPairingSessionRecord,
  StoredPushTokenRecord,
  StoredSessionRecord,
  StoredUserRecord,
} from "./types.js";

/**
 * PostgreSQL + Drizzle ORM implementation of CloudApiStore (ADR-001 zero-content cloud authority),
 * built on `@voidmix/drizzle/pg/query` driver-agnostic repositories and bulk helpers.
 */
export class PgCloudApiStore implements CloudApiStore {
  readonly #db: CloudDatabase;
  readonly #users: PgRepository<typeof users, string>;
  readonly #oauthAccounts: PgRepository<typeof oauthAccounts, string>;
  readonly #oauthStates: PgRepository<typeof oauthStates, string>;
  readonly #sessions: PgRepository<typeof sessions, string>;
  readonly #devices: PgRepository<typeof devices, string>;
  readonly #pairingSessions: PgRepository<typeof pairingSessions, string>;
  readonly #pushTokens: PgRepository<typeof pushTokens, string>;

  constructor(db: CloudDatabase) {
    this.#db = db;
    this.#users = createPgRepository(db, users, {
      idColumn: users.id,
      createdAtColumn: users.createdAt,
      updatedAtColumn: users.updatedAt,
    });
    this.#oauthAccounts = createPgRepository(db, oauthAccounts, { idColumn: oauthAccounts.id });
    this.#oauthStates = createPgRepository(db, oauthStates, { idColumn: oauthStates.state });
    this.#sessions = createPgRepository(db, sessions, { idColumn: sessions.id });
    this.#devices = createPgRepository(db, devices, { idColumn: devices.id });
    this.#pairingSessions = createPgRepository(db, pairingSessions, {
      idColumn: pairingSessions.code,
    });
    this.#pushTokens = createPgRepository(db, pushTokens, { idColumn: pushTokens.id });
  }

  #mapUser(row: typeof users.$inferSelect | null): StoredUserRecord | null {
    if (!row || !row.passwordHash) return null;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      emailVerified: row.emailVerified,
      createdAt: row.createdAt.toISOString(),
      passwordHash: row.passwordHash,
    };
  }

  async findUserByEmail(email: string): Promise<StoredUserRecord | null> {
    return this.#mapUser(await this.#users.findOne(eq(users.email, email.toLowerCase())));
  }

  async findUserById(userId: string): Promise<StoredUserRecord | null> {
    return this.#mapUser(await this.#users.findById(userId));
  }

  async createUser(user: StoredUserRecord): Promise<void> {
    const createdAt = new Date(user.createdAt);
    await this.#users.insert({
      id: user.id,
      email: user.email.toLowerCase(),
      name: user.name,
      passwordHash: user.passwordHash,
      emailVerified: user.emailVerified,
      createdAt,
      updatedAt: createdAt,
    });
  }

  async updateUserPasswordHash(userId: string, passwordHash: string): Promise<boolean> {
    const updated = await this.#users.updateById(userId, {
      passwordHash,
      updatedAt: new Date(),
    });
    return updated !== null;
  }

  async markUserEmailVerified(userId: string): Promise<boolean> {
    const updated = await this.#users.updateById(userId, {
      emailVerified: true,
      updatedAt: new Date(),
    });
    return updated !== null;
  }

  async findUserByOAuthAccount(
    provider: OAuthProvider,
    providerAccountId: string,
  ): Promise<StoredUserRecord | null> {
    const linked = await this.#oauthAccounts.findOne(
      whereAll(
        eq(oauthAccounts.provider, provider),
        eq(oauthAccounts.providerAccountId, providerAccountId),
      )!,
    );
    if (!linked) return null;
    return this.findUserById(linked.userId);
  }

  async linkOAuthAccount(record: StoredOAuthAccountRecord): Promise<void> {
    const existing = await this.#oauthAccounts.findOne(
      whereAll(
        eq(oauthAccounts.provider, record.provider),
        eq(oauthAccounts.providerAccountId, record.providerAccountId),
      )!,
    );
    if (existing) return;
    await this.#oauthAccounts.insert({
      id: record.id,
      userId: record.userId,
      provider: record.provider,
      providerAccountId: record.providerAccountId,
      email: record.email.toLowerCase(),
      createdAt: new Date(record.createdAt),
    });
  }

  async createOAuthState(record: StoredOAuthStateRecord): Promise<void> {
    await this.#oauthStates.insert({
      state: record.state,
      provider: record.provider,
      redirectTo: record.redirectTo,
      callbackUrl: record.callbackUrl,
      expiresAt: new Date(record.expiresAt),
      consumedAt: null,
    });
  }

  async consumeOAuthState(
    state: string,
    provider: OAuthProvider,
    nowIso: string,
  ): Promise<StoredOAuthStateRecord | null> {
    const nowDate = new Date(nowIso);
    const claimed = await pgUpdateMany(this.#db, oauthStates, {
      where: whereAll(
        eq(oauthStates.state, state),
        eq(oauthStates.provider, provider),
        isNull(oauthStates.consumedAt),
        gt(oauthStates.expiresAt, nowDate),
      )!,
      set: { consumedAt: nowDate },
      returning: true,
    });
    const row = claimed[0];
    if (!row) return null;
    return {
      state: row.state,
      provider: row.provider as OAuthProvider,
      redirectTo: row.redirectTo,
      callbackUrl: row.callbackUrl,
      expiresAt: row.expiresAt.toISOString(),
      consumedAt: row.consumedAt ? row.consumedAt.toISOString() : null,
    };
  }

  async createSession(session: StoredSessionRecord): Promise<void> {
    await this.#sessions.insert({
      id: session.sessionId,
      userId: session.userId,
      tokenHash: session.tokenHash,
      expiresAt: new Date(session.expiresAt),
    });
  }

  async findSessionByTokenHash(tokenHash: string): Promise<StoredSessionRecord | null> {
    const row = await this.#sessions.findOne(eq(sessions.tokenHash, tokenHash));
    if (!row) return null;
    return {
      sessionId: row.id,
      userId: row.userId,
      tokenHash: row.tokenHash,
      expiresAt: row.expiresAt.toISOString(),
    };
  }

  async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    await this.#sessions.deleteWhere(eq(sessions.tokenHash, tokenHash));
  }

  async listDevices(userId: string): Promise<CloudDeviceSummary[]> {
    const rows = await this.#devices.findMany({
      where: eq(devices.ownerUserId, userId),
      orderBy: asc(devices.createdAt),
    });
    return rows.map((row) => ({
      deviceId: row.id,
      label: row.label,
      surface: row.surface as AuthClientSurface,
      publicKeyFingerprint: row.publicKeyFingerprint,
      lastSeenAt: row.lastSeenAt ? row.lastSeenAt.toISOString() : null,
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    }));
  }

  async registerDevice(userId: string, device: CloudDeviceSummary): Promise<void> {
    await this.#devices.insert({
      id: device.deviceId,
      ownerUserId: userId,
      label: device.label,
      surface: device.surface,
      publicKeyFingerprint: device.publicKeyFingerprint,
      lastSeenAt: device.lastSeenAt ? new Date(device.lastSeenAt) : null,
      revokedAt: device.revokedAt ? new Date(device.revokedAt) : null,
    });
  }

  async revokeDevice(userId: string, deviceId: string, revokedAt: string): Promise<boolean> {
    const count = await this.#devices.updateMany({
      where: whereAll(eq(devices.ownerUserId, userId), eq(devices.id, deviceId))!,
      set: { revokedAt: new Date(revokedAt) },
    });
    return count > 0;
  }

  async createPairingSession(record: StoredPairingSessionRecord): Promise<void> {
    await this.#pairingSessions.insert({
      code: record.pairingCode,
      ownerUserId: record.ownerUserId,
      hostDeviceId: record.hostDeviceId,
      hostPublicKeyFingerprint: record.hostPublicKeyFingerprint,
      expiresAt: new Date(record.expiresAt),
      claimedAt: record.claimedAt ? new Date(record.claimedAt) : null,
    });
  }

  async claimPairingSession(
    userId: string,
    pairingCode: string,
    claimedAt: string,
  ): Promise<StoredPairingSessionRecord | null> {
    const claimedDate = new Date(claimedAt);
    const updated = await pgUpdateMany(this.#db, pairingSessions, {
      where: whereAll(
        eq(pairingSessions.code, pairingCode),
        eq(pairingSessions.ownerUserId, userId),
        isNull(pairingSessions.claimedAt),
        gt(pairingSessions.expiresAt, claimedDate),
      )!,
      set: { claimedAt: claimedDate },
      returning: true,
    });
    const row = updated[0];
    if (!row) return null;
    return {
      pairingCode: row.code,
      ownerUserId: row.ownerUserId,
      hostDeviceId: row.hostDeviceId,
      hostPublicKeyFingerprint: row.hostPublicKeyFingerprint,
      expiresAt: row.expiresAt.toISOString(),
      claimedAt: row.claimedAt ? row.claimedAt.toISOString() : null,
    };
  }

  async registerPushToken(record: StoredPushTokenRecord): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const txPushTokens = this.#pushTokens.withTx(tx);
      await txPushTokens.deleteWhere(
        whereAll(
          eq(pushTokens.ownerUserId, record.ownerUserId),
          eq(pushTokens.deviceId, record.deviceId),
          eq(pushTokens.platform, record.platform),
        )!,
      );
      await txPushTokens.insert({
        id: record.id,
        ownerUserId: record.ownerUserId,
        deviceId: record.deviceId,
        platform: record.platform,
        token: record.token,
        createdAt: new Date(record.createdAt),
      });
    });
  }

  async listPushTokens(userId: string): Promise<StoredPushTokenRecord[]> {
    const rows = await this.#pushTokens.findMany({
      where: eq(pushTokens.ownerUserId, userId),
      orderBy: asc(pushTokens.createdAt),
    });
    return rows.map((row) => ({
      id: row.id,
      ownerUserId: row.ownerUserId,
      deviceId: row.deviceId,
      platform: row.platform as StoredPushTokenRecord["platform"],
      token: row.token,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async deletePushToken(userId: string, pushTokenId: string): Promise<boolean> {
    const deleted = await pgDeleteWhere(
      this.#db,
      pushTokens,
      whereAll(eq(pushTokens.ownerUserId, userId), eq(pushTokens.id, pushTokenId))!,
    );
    return deleted > 0;
  }
}

/**
 * PostgreSQL-backed single-use PKCE authorization code store for multi-replica Cloud API deployments.
 */
export class PgNativeAuthCodeStore implements NativeAuthCodeStore {
  readonly #db: CloudDatabase;
  readonly #codes: PgRepository<typeof nativeAuthCodes, string>;
  readonly #nowMs: () => number;

  constructor(db: CloudDatabase, nowMs: () => number = () => Date.now()) {
    this.#db = db;
    this.#codes = createPgRepository(db, nativeAuthCodes, { idColumn: nativeAuthCodes.code });
    this.#nowMs = nowMs;
  }

  async issue(input: {
    userId: string;
    surface: "desktop" | "mobile" | "cli";
    codeChallenge: string;
    redirectUri: string;
    ttlMs?: number;
  }): Promise<IssuedNativeAuthCode> {
    const code = toBase64Url(randomBytes(24));
    const expiresAtMs = this.#nowMs() + (input.ttlMs ?? 5 * 60_000);
    await this.#codes.insert({
      code,
      userId: input.userId,
      surface: input.surface,
      codeChallenge: input.codeChallenge,
      redirectUri: input.redirectUri,
      expiresAt: new Date(expiresAtMs),
      consumedAt: null,
    });
    return {
      code,
      userId: input.userId,
      surface: input.surface,
      codeChallenge: input.codeChallenge,
      redirectUri: input.redirectUri,
      expiresAtMs,
    };
  }

  async consume(
    rawInput: NativeAuthExchangeInput,
  ): Promise<{ ok: true; userId: string } | { ok: false; code: string; message: string }> {
    const input = NativeAuthExchangeInputSchema.parse(rawInput);
    const now = this.#nowMs();

    // Atomically mark code consumed so concurrent replays cannot both succeed.
    const claimed = await pgUpdateMany(this.#db, nativeAuthCodes, {
      where: whereAll(eq(nativeAuthCodes.code, input.code), isNull(nativeAuthCodes.consumedAt))!,
      set: { consumedAt: new Date(now) },
      returning: true,
    });

    const record = claimed[0];
    if (!record) {
      return {
        ok: false,
        code: "INVALID_CODE",
        message: "Authorization code not found or already used",
      };
    }

    if (record.expiresAt.getTime() < now) {
      return { ok: false, code: "CODE_EXPIRED", message: "Authorization code has expired" };
    }
    if (record.surface !== input.surface || record.redirectUri !== input.redirectUri) {
      return {
        ok: false,
        code: "REDIRECT_MISMATCH",
        message: "Client surface or redirectUri mismatch",
      };
    }

    const pkceValid = await verifyPkceS256(input.codeVerifier, record.codeChallenge);
    if (!pkceValid) {
      return {
        ok: false,
        code: "PKCE_MISMATCH",
        message: "PKCE code_verifier verification failed",
      };
    }

    return { ok: true, userId: record.userId };
  }
}
