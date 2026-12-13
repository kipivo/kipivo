import { MobilePairing } from "./mobile-pairing";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { KipivoClient } from "@kipivo/client";

import { Drawer, SettingsLayout, Button, UnsavedChangesDialog } from "@kipivo/ui/web";
import { useEffect, useState } from "react";
import { ProviderSettings, useProviderSettings } from "./provider-settings";
import { SecretSettings, useSecretSettings } from "./secret-settings";
import { McpSettings, useMcpSettings } from "./mcp-settings";
import { MaintenanceSettings, useMaintenanceSettings } from "./maintenance-settings";
export interface SettingsDrawerProps {
  userId: string;
  open: boolean;
  isTauri: boolean;
  connected: boolean;
  hostId: string;
  apiBaseUrl: string;
  accessToken?: string;
  client: KipivoClient;
  onClose: () => void;
  onStatusMessage: (msg: string) => void;
}

type DrawerTab = "models" | "keys" | "mcp" | "pairing" | "maintenance";
export function SettingsDrawer({
  userId,
  open,
  isTauri,
  connected,
  hostId,
  apiBaseUrl,
  accessToken,
  client,
  onClose,
  onStatusMessage,
}: SettingsDrawerProps) {
  const t = useTranslations();
  const [tab, setTab] = useState<DrawerTab>("models");
  const [leaving, setLeaving] = useState<{
    tab: DrawerTab | "close";
    keyName?: string;
    profile?: string;
  }>();
  const [drawerNotice, setDrawerNotice] = useState<string | null>(null);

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
    if (!open) return;
    setDrawerNotice(null);
    setSharing(undefined);
    void loadProviders();
    void loadSecrets();
    void loadMcp();
  }, [open, loadProviders, loadSecrets, loadMcp]);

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
      onClose();
      return;
    }
    if (next.keyName && next.profile) {
      setSecretName(next.keyName);
      setDrawerNotice(t("settings.keyFor", { profile: next.profile }));
    }
    setTab(next.tab);
  }
  return (
    <Drawer
      open={open}
      onOpenChange={(value) => {
        if (!value) go({ tab: "close" });
      }}
      side="right"
      title={t("settings.title")}
      closeLabel={t("settings.close")}
      description={t("setup.hostId") + " " + hostId}
      className="max-w-xl"
    >
      <SettingsLayout>
        <div className="flex flex-wrap gap-1 border-b border-border px-4 py-2">
          {(
            [
              ["models", t("settings.models")],
              ["keys", t("settings.keys")],
              ["mcp", "MCP"],
              ["pairing", t("settings.pairing")],
              ["maintenance", t("settings.backup")],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              size="sm"
              variant={tab === id ? "primary" : "ghost"}
              aria-pressed={tab === id}
              onClick={() => go({ tab: id })}
            >
              {label}
            </Button>
          ))}
        </div>

        <div className="min-w-0 space-y-4 text-sm">
          {drawerNotice && (
            <div
              role="status"
              className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-primary"
            >
              {drawerNotice}
            </div>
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
      </SettingsLayout>
      <UnsavedChangesDialog
        open={!!leaving}
        onStay={() => setLeaving(undefined)}
        onDiscard={() => {
          if (leaving) go(leaving, true);
        }}
      />
    </Drawer>
  );
}
