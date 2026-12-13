import type { AuthUser } from "@kipivo/auth";
export interface DesktopAuthAccount {
  user: AuthUser;
  apiBaseUrl: string;
  verifiedAt?: number;
  accessToken?: string;
  expiresAt: string;
}

export interface CoreHealthSnapshot {
  status: "ok";
  version: string;
  hostId: string;
  runnerConnected: boolean;
}
