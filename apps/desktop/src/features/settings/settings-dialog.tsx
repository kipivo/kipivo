import { MobilePairing } from "./mobile-pairing";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { KipivoClient } from "@kipivo/client";

import { Alert, Button, Dialog, UnsavedChangesDialog } from "@kipivo/ui/web";
import { useEffect, useState } from "react";
import { ProviderSettings, useProviderSettings } from "./provider-settings";
import { SecretSettings, useSecretSettings } from "./secret-settings";
import { McpSettings, useMcpSettings } from "./mcp-settings";
import { MaintenanceSettings, useMaintenanceSettings } from "./maintenance-settings";
import type { CoreHealthSnapshot, DesktopAuthAccount } from "../../lib/desktop-account";
import type { SettingsTab } from "../../stores/cockpit-store";
import { AccountSettings } from "./account-settings";

export type DrawerNotice = {
  tone: "info" | "success" | "error";
  text: string;
} | null;

interface SettingsDialogProps {
  account: DesktopAuthAccount;
  tab: SettingsTab | null;
  isTauri: boolean;
  health: CoreHealthSnapshot | null;
  client: KipivoClient;
  onNavigate: (tab: SettingsTab | "setup" | null) => void;
  onSignOut: () => Promise<void>;
  onStatusMessage: (msg: string) => void;
}

export function SettingsDialog({
  account,
  tab,
  isTauri,
  health,
  client,
  onNavigate,
  onSignOut,
  onStatusMessage,
}: SettingsDialogProps) {
  const {
    user: { id: userId },
    apiBaseUrl,
    accessToken,
  } = account;
  const connected = !!health;
  const open = tab !== null;
  const loadTools = open && tab !== "account";
  const t = useTranslations();
  const [leaving, setLeaving] = useState<{
    tab: SettingsTab | "close" | "setup";
    keyName?: string;
    profile?: string;
  }>();
  const [drawerNotice, setDrawerNotice] = useState<DrawerNotice>(null);

  // Keep drafts and in-flight operations alive while the selected tab changes.
  const connection = { client, connected, setDrawerNotice };
  const models = useProviderSettings(connection);
  const { loadProviders, setSharing, keyUsers } = models;
  const secrets = useSecretSettings({ userId, isTauri, setDrawerNotice, keyUsers, loadProviders });
  const { loadSecrets, setSecretName } = secrets;
  const mcp = useMcpSettings(connection);
  const { loadMcp } = mcp;
  const maintenance = useMaintenanceSettings({ ...connection, onStatusMessage });
  useEffect(() => {
    if (!loadTools) return;
    setDrawerNotice(null);
    setSharing(undefined);
    void loadProviders();
    void loadSecrets();
    void loadMcp();
  }, [loadTools, loadProviders, loadSecrets, loadMcp]);

  function clear() {
    models.clear();
    secrets.clear();
    mcp.clear();
    setLeaving(undefined);
    setDrawerNotice(null);
  }
  useEffect(() => {
    if (!open) clear();
  }, [open]);
  function go(next: NonNullable<typeof leaving>, discard = false) {
    if (next.tab === tab || models.savingProfile || secrets.savingSecret || mcp.registering) return;
    if (!discard && (models.dirty || secrets.dirty || mcp.dirty)) {
      setLeaving(next);
      return;
    }
    clear();
    if (next.tab === "close") {
      onNavigate(null);
      return;
    }
    if (next.keyName && next.profile) {
      setSecretName(next.keyName);
      setDrawerNotice({ tone: "info", text: t("settings.keyFor", { profile: next.profile }) });
    }
    onNavigate(next.tab);
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) go({ tab: "close" });
      }}
      width="min(50rem, 94vw)"
      className="flex max-h-[92dvh] flex-col overflow-hidden [&>div:last-child]:min-h-0"
      title={t("desktop.preferences")}
      closeLabel={t("settings.close")}
    >
      <div className="flex h-[min(32rem,72dvh)] min-h-0 flex-col gap-4 sm:flex-row sm:gap-6">
        <nav
          aria-label={t("desktop.preferences")}
          className="flex shrink-0 flex-wrap content-start gap-1 border-b border-border pb-3 sm:w-40 sm:flex-col sm:flex-nowrap sm:border-r sm:border-b-0 sm:pr-4"
        >
          {(
            [
              ["account", t("desktop.account")],
              ["models", t("settings.models")],
              ["keys", t("settings.keys")],
              ["mcp", "MCP"],
              ["pairing", t("settings.pairing")],
              ["maintenance", t("settings.backup")],
            ] as const
          ).map(([id, label]) => {
            const active = tab === id;
            return (
              <Button
                key={id}
                size="sm"
                className={`justify-start sm:h-9 sm:w-full sm:text-sm ${
                  active
                    ? "bg-accent font-medium text-accent-foreground hover:bg-accent"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                variant="ghost"
                aria-pressed={active}
                onClick={() => go({ tab: id })}
              >
                {label}
              </Button>
            );
          })}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          {drawerNotice && (
            <Alert
              tone={drawerNotice.tone === "error" ? "error" : "info"}
              className={
                drawerNotice.tone === "success"
                  ? "shrink-0 border-success/35 bg-success-soft/60 text-xs text-foreground"
                  : "shrink-0 text-xs"
              }
            >
              {drawerNotice.text}
            </Alert>
          )}
          <div
            key={tab}
            className="min-h-0 min-w-0 flex-1 space-y-4 overflow-auto px-1 pb-4 text-sm"
          >
            {tab === "account" && (
              <AccountSettings
                account={account}
                health={health}
                onSignOut={onSignOut}
                onSetup={() => go({ tab: "setup" })}
              />
            )}

            {tab === "models" && (
              <ProviderSettings
                state={models}
                onKey={(keyName, profile) => go({ tab: "keys", keyName, profile })}
              />
            )}
            {tab === "keys" && <SecretSettings state={secrets} />}
            {tab === "mcp" && <McpSettings state={mcp} />}
            {open && tab === "pairing" && (
              <MobilePairing apiBaseUrl={apiBaseUrl} accessToken={accessToken} />
            )}

            {tab === "maintenance" && <MaintenanceSettings state={maintenance} />}
          </div>
        </div>
      </div>
      <UnsavedChangesDialog
        open={!!leaving}
        onStay={() => setLeaving(undefined)}
        onDiscard={() => {
          if (leaving) go(leaving, true);
        }}
      />
    </Dialog>
  );
}
