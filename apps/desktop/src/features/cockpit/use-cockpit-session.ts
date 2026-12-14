import { useWorkspaceSnapshot } from "./use-workspace-snapshot";
import { useTranslations } from "@kipivo/i18n/desktop";
import { createAuthClient } from "@kipivo/auth/client";
import { invoke } from "@tauri-apps/api/core";

import { useCallback, useRef, useEffect, useMemo } from "react";
import { desktopClient, isTauriRuntime } from "../../adapters/desktop-session";
import type { DesktopAuthAccount } from "../../lib/desktop-account";
import { useStore } from "zustand";
import type { CockpitStore } from "../../stores/cockpit-store";
type SessionOptions = {
  ui: CockpitStore;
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
  ui,
}: SessionOptions) {
  const t = useTranslations();
  const health = useStore(ui.store, (s) => s.health);
  const workspaces = useStore(ui.store, (s) => s.workspaces);
  const connected = health !== null;
  const generation = useRef(0);
  const userId = account?.user.id;
  const client = useMemo(() => desktopClient(userId), [userId]);

  const snapshot = useWorkspaceSnapshot(client, userId, selected, setStatusBanner);
  const { syncWorkspace, syncWorkspaceState, setActiveWorkspaceId } = snapshot;
  const refreshLocalCore = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const request = ++generation.current;
    try {
      await invoke("kipivo_auto_start_daemon", { userId });
      await client.connect();
      const healthSnap = await client.rpc.health();
      const list = await client.rpc.workspaces.list();
      if (request !== generation.current) return;
      ui.connected(healthSnap, list);
      const currentSelected = syncWorkspace.current;
      const target = list.find((ws) => ws.id === currentSelected);
      if (target && syncWorkspace.current === target.id) {
        setActiveWorkspaceId(target.id);
        // A projection failure is reported and retried by the coordinator.
        await syncWorkspaceState(target.id).catch(() => {});
      }
    } catch {
      if (request === generation.current) ui.disconnected();
    }
  }, [client, syncWorkspaceState, userId, syncWorkspace, setActiveWorkspaceId, ui]);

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
    addWorkspace: ui.addWorkspace,
    snapshot,
    refreshLocalCore,
    handleSignOut,
  };
}
