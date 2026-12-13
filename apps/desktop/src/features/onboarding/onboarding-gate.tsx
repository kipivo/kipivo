import type { AuthUser } from "@kipivo/auth";
import type { KipivoClient } from "@kipivo/client";
import type { Workspace } from "@kipivo/protocol/domain";

import { WorkspaceSetup } from "./workspace-setup";
import { DesktopSignIn } from "./desktop-sign-in";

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

export interface DesktopOnboardingGateProps {
  isTauri: boolean;
  connected: boolean;
  health: CoreHealthSnapshot | null;
  workspaces: readonly Workspace[];
  account: DesktopAuthAccount | null;
  client: KipivoClient;
  onAuthenticated: (account: DesktopAuthAccount) => Promise<void>;
  onRefreshCore: () => Promise<void>;
  activeWorkspaceId: string | null;
  onWorkspaceCreated: (workspace: Workspace) => void;
  onCompleteOnboarding: (selectedWorkspaceId: string | null, projectId?: string) => void;
  onSignOut: () => void;
}

export function DesktopOnboardingGate(props: DesktopOnboardingGateProps) {
  return props.account ? (
    <WorkspaceSetup {...props} account={props.account} />
  ) : (
    <DesktopSignIn {...props} />
  );
}
