import { LocalCockpit } from "../features/cockpit/local-cockpit";
import {
  AUTH_STORAGE_KEY,
  isTauriRuntime,
  readStoredAccount,
  desktopClient,
} from "../adapters/desktop-session";
import { BotFloatChat } from "../features/bot/bot-workbench-chat";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type BotDestination } from "../features/bot/bot-quick-access";
import { getClientLocale, useLocale, useTranslations } from "@kipivo/i18n/desktop";
import { sessionValid, refreshLocalSession } from "@kipivo/client";
import { createFileRoute } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { type DesktopAuthAccount } from "../features/onboarding/onboarding-gate";
export const Route = createFileRoute("/")({
  component: DesktopCockpitPage,
});

function DesktopCockpitPage() {
  const { setLocale } = useLocale();
  const [floating, setFloating] = useState<boolean>();
  useEffect(() => {
    // The packaged desktop ships one pre-rendered entry point for all languages.
    function update() {
      void setLocale(getClientLocale());
    }
    update();
    window.addEventListener("focus", update);
    return () => window.removeEventListener("focus", update);
  }, [setLocale]);
  useEffect(() => {
    setFloating(isTauriRuntime() && getCurrentWindow().label === "bot-float");
  }, []);
  if (floating === undefined) return null;
  return floating ? <FloatingPage /> : <MainCockpitPage />;
}
function FloatingPage() {
  const [userId, setUserId] = useState(() => readStoredAccount()?.user.id);
  const client = useMemo(() => desktopClient(userId), [userId]);
  useEffect(() => {
    const check = () => {
      if (readStoredAccount()?.user.id !== userId) setUserId(undefined);
    };
    window.addEventListener("storage", check);
    window.addEventListener("focus", check);
    const interval = setInterval(check, 1000);
    return () => {
      window.removeEventListener("storage", check);
      window.removeEventListener("focus", check);
      clearInterval(interval);
    };
  }, [userId]);
  return userId ? <BotFloatChat key={userId} rpc={client.rpc} userId={userId} /> : null;
}
function MainCockpitPage() {
  const [deskOpen, setDeskOpen] = useState(false);
  const t = useTranslations();
  const [authHydrated, setAuthHydrated] = useState(false);
  const [destination, setDestination] = useState<BotDestination>();
  const [account, setAccount] = useState<DesktopAuthAccount | null>(null);
  const signOut = useCallback(() => {
    setDeskOpen(false);
    setSelected(undefined);
    setDestination(undefined);
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
    if (isTauriRuntime()) {
      void invoke("kipivo_select_account", { userId: null }).catch(() => {});
    }
    setAccount(null);
  }, []);
  useEffect(() => {
    let disposed = false;
    void (async () => {
      let stored = readStoredAccount();
      if (stored && isTauriRuntime()) {
        try {
          const userId = stored.user.id;
          const token = await invoke<string | null>("kipivo_select_account", { userId });
          if (token) stored.accessToken = token;
          else if (stored.nativeToken) stored = null;
        } catch {
          stored = null;
        }
      }
      if (!disposed) {
        if (!stored) signOut();
        else setAccount(stored);
        setAuthHydrated(true);
      }
    })();
    return () => {
      disposed = true;
    };
  }, [signOut]);
  useEffect(() => {
    if (!account) return;
    let disposed = false;
    const checkExpiry = () => {
      if (!sessionValid(account.expiresAt)) signOut();
    };
    const deadline = setTimeout(
      checkExpiry,
      Math.max(0, Date.parse(account.expiresAt) - Date.now()),
    );
    window.addEventListener("focus", checkExpiry);
    const refresh = async () => {
      if (Date.now() - (account.verifiedAt ?? 0) < 86400000) return;
      const next = await refreshLocalSession(account, account.apiBaseUrl);
      if (disposed) return;
      if (!next || next.user.id !== account.user.id) {
        signOut();
        return;
      }
      if (next !== account) await saveAccount(next, true).catch(signOut);
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 3600000);
    return () => {
      disposed = true;
      clearTimeout(deadline);
      clearInterval(timer);
      window.removeEventListener("focus", checkExpiry);
    };
  }, [account, signOut]);
  async function saveAccount(next: DesktopAuthAccount, refreshing = false) {
    const updated = { ...next, verifiedAt: Date.now() };
    if (isTauriRuntime()) {
      const userId = updated.user.id;
      await invoke("kipivo_select_account", {
        userId,
        refreshing,
        expiresAtMs: Date.parse(updated.expiresAt),
        accessToken: updated.accessToken ?? null,
      });
      if (refreshing && readStoredAccount()?.user.id !== userId) return;
    }
    window.localStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({ ...updated, nativeToken: !!updated.accessToken, accessToken: undefined }),
    );
    setAccount(updated);
  }
  const [selected, setSelected] = useState<{ workspaceId: string; projectId?: string }>();
  if (!authHydrated) return <div>{t("cockpit.initializing")}</div>;
  return (
    <LocalCockpit
      key={JSON.stringify([account?.user.id, selected?.workspaceId])}
      selected={selected?.workspaceId}
      initialProjectId={selected?.projectId}
      destination={destination}
      deskOpen={deskOpen}
      setDeskOpen={setDeskOpen}
      openDestination={(link) => {
        setDeskOpen(false);
        setSelected(undefined);
        setDestination(link);
      }}
      selectWorkspace={(workspaceId, projectId) => {
        setDeskOpen(false);
        setDestination(undefined);
        setSelected(workspaceId ? { workspaceId, projectId } : undefined);
      }}
      account={account}
      onLogin={saveAccount}
      onLogout={signOut}
    />
  );
}
