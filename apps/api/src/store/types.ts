import type { AuthUser, CloudDeviceSummary } from "@kipivo/auth";

export interface StoredUserRecord extends AuthUser {
  passwordHash: string;
}

export interface StoredSessionRecord {
  sessionId: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
}

export interface CloudApiStore {
  findUserByEmail(email: string): Promise<StoredUserRecord | null>;
  findUserById(userId: string): Promise<StoredUserRecord | null>;
  createUser(user: StoredUserRecord): Promise<void>;
  createSession(session: StoredSessionRecord): Promise<void>;
  findSessionByTokenHash(tokenHash: string): Promise<StoredSessionRecord | null>;
  deleteSessionByTokenHash(tokenHash: string): Promise<void>;
  listDevices(userId: string): Promise<CloudDeviceSummary[]>;
  registerDevice(userId: string, device: CloudDeviceSummary): Promise<void>;
  revokeDevice(userId: string, deviceId: string, revokedAt: string): Promise<boolean>;
}
