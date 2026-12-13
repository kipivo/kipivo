import { useWorkspaceSnapshot } from "./use-workspace-snapshot";
import { useTranslations } from "@kipivo/i18n/desktop";
import { createAuthClient } from "@kipivo/auth/client";
import { invoke } from "@tauri-apps/api/core";

import { useCallback, useState, useEffect, useMemo } from "react";
import { desktopClient, isTauriRuntime } from "../../adapters/desktop-session";
import type { CoreHealthSnapshot, DesktopAuthAccount } from "../onboarding/onboarding-gate";
import type { Workspace } from "@kipivo/protocol/domain";
type SessionOptions = {
  account: DesktopAuthAccount | null;
  selected?: string;
  setStatusBanner: (message: string) => void;
  selectWorkspace: () => void;
  onLogout: () => void;
};
export function useCockpitSession({
  account,
  selected,
  setStatusBanner,
  selectWorkspace,
  onLogout,
}: SessionOptions) {
  const t = useTranslations();
  const [connected, setConnected] = useState(false);
  const [health, setHealth] = useState<CoreHealthSnapshot | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const userId = account?.user.id;
  const client = useMemo(() => desktopClient(userId), [userId]);

  const snapshot = useWorkspaceSnapshot(client, userId, selected);
  const { syncWorkspace, syncWorkspaceState, setActiveWorkspaceId } = snapshot;
  const refreshLocalCore = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      await invoke("kipivo_auto_start_daemon", { userId });
      await client.connect();
      const healthSnap = await client.rpc.health();
      setHealth(healthSnap);
      const list = await client.rpc.workspaces.list();
      setWorkspaces(list);
      setConnected(true);
      const target = list.find((ws) => ws.id === selected);
      if (target && syncWorkspace.current === target.id) {
        setActiveWorkspaceId(target.id);
        await syncWorkspaceState(target.id);
      }
    } catch {
      setConnected(false);
      setHealth(null);
    }
  }, [client, selected, syncWorkspaceState, userId, syncWorkspace, setActiveWorkspaceId]);

  useEffect(() => {
    if (account) void refreshLocalCore();
  }, [account?.user.id, refreshLocalCore]);
  useEffect(() => {
    if (!connected || !account) return;
    void client.rpc.botPlans
      .session({ source: "desktop", expiresAt: account.expiresAt })
      .catch(() => setStatusBanner(t("bot.sessionError")));
  }, [client, connected, account?.expiresAt]);

  async function handleSignOut() {
    if (connected)
      await client.rpc.botPlans.session({ source: "desktop", expiresAt: null }).catch(() => {});
    selectWorkspace();
    onLogout();
    if (account)
      await createAuthClient({
        apiBaseUrl: account.apiBaseUrl,
        getAccessToken: () => account.accessToken ?? null,
      })
        .signOut()
        .catch(() => {});
  }

  return {
    connected,
    client,
    userId,
    health,
    workspaces,
    setWorkspaces,
    snapshot,
    refreshLocalCore,
    handleSignOut,
  };
}
