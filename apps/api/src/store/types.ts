import type { CloudDeviceSummary } from "@kipivo/auth";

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

/**
 * Kipivo zero-content Cloud product store (devices, pairing sessions, push tokens).
 * User, session, OAuth account, and verification tables are owned by Better Auth.
 */
export interface CloudApiStore {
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
