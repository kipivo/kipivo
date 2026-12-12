import type { AuthUser, CloudDeviceSummary, OAuthProvider } from "@kipivo/auth";

export interface StoredUserRecord extends AuthUser {
  passwordHash: string;
}

export interface StoredSessionRecord {
  sessionId: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
}

export interface StoredPairingSessionRecord {
  pairingCode: string;
  ownerUserId: string;
  hostDeviceId: string;
  hostPublicKeyFingerprint: string;
  expiresAt: string;
  claimedAt: string | null;
}

export interface StoredPushTokenRecord {
  id: string;
  ownerUserId: string;
  deviceId: string;
  platform: "ios" | "android" | "web";
  token: string;
  createdAt: string;
}

export interface StoredOAuthAccountRecord {
  id: string;
  userId: string;
  provider: OAuthProvider;
  providerAccountId: string;
  email: string;
  createdAt: string;
}

export interface StoredOAuthStateRecord {
  state: string;
  provider: OAuthProvider;
  redirectTo: string;
  callbackUrl: string;
  expiresAt: string;
  consumedAt: string | null;
}

export interface CloudApiStore {
  findUserByEmail(email: string): Promise<StoredUserRecord | null>;
  findUserById(userId: string): Promise<StoredUserRecord | null>;
  createUser(user: StoredUserRecord): Promise<void>;
  updateUserPasswordHash(userId: string, passwordHash: string): Promise<boolean>;
  markUserEmailVerified(userId: string): Promise<boolean>;
  findUserByOAuthAccount(
    provider: OAuthProvider,
    providerAccountId: string,
  ): Promise<StoredUserRecord | null>;
  linkOAuthAccount(record: StoredOAuthAccountRecord): Promise<void>;
  createOAuthState(record: StoredOAuthStateRecord): Promise<void>;
  consumeOAuthState(
    state: string,
    provider: OAuthProvider,
    nowIso: string,
  ): Promise<StoredOAuthStateRecord | null>;
  createSession(session: StoredSessionRecord): Promise<void>;
  findSessionByTokenHash(tokenHash: string): Promise<StoredSessionRecord | null>;
  deleteSessionByTokenHash(tokenHash: string): Promise<void>;
  listDevices(userId: string): Promise<CloudDeviceSummary[]>;
  registerDevice(userId: string, device: CloudDeviceSummary): Promise<void>;
  revokeDevice(userId: string, deviceId: string, revokedAt: string): Promise<boolean>;
  createPairingSession(record: StoredPairingSessionRecord): Promise<void>;
  claimPairingSession(
    userId: string,
    pairingCode: string,
    claimedAt: string,
  ): Promise<StoredPairingSessionRecord | null>;
  registerPushToken(record: StoredPushTokenRecord): Promise<void>;
  listPushTokens(userId: string): Promise<StoredPushTokenRecord[]>;
  deletePushToken(userId: string, pushTokenId: string): Promise<boolean>;
}
