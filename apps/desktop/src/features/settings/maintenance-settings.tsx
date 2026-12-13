import { useTranslations } from "@kipivo/i18n/desktop";
import type { KipivoClient } from "@kipivo/client";
import { Button } from "@kipivo/ui/web";
import { useState } from "react";
export function useMaintenanceSettings({
  client,
  connected,
  onStatusMessage,
  setDrawerNotice,
}: {
  client: KipivoClient;
  connected: boolean;
  onStatusMessage: (msg: string) => void;
  setDrawerNotice: (msg: string | null) => void;
}) {
  const t = useTranslations();
  const [checking, setChecking] = useState(false);
  async function handleExportDiagnostics() {
    if (!connected) {
      setDrawerNotice(t("settings.connectExport"));
      return;
    }
    const res = await client.rpc.diagnostics.export();
    const msg = t("settings.exported", { count: res.redactionCount, path: res.bundlePath });
    setDrawerNotice(msg);
    onStatusMessage(msg);
  }

  async function handleOnlineBackup() {
    if (!connected) {
      setDrawerNotice(t("settings.connectBackup"));
      return;
    }
    setChecking(true);
    try {
      const res = await client.rpc.backup.create();
      const verified = await client.rpc.backup.verify({ backupDbPath: res.backupPath });
      const msg =
        verified.ok && verified.compatibleWithCurrentSchema
          ? t("preview.verified", { pages: res.pagesCopied, path: res.backupPath })
          : t("preview.backupFailed");
      setDrawerNotice(msg);
      onStatusMessage(msg);
    } catch {
      setDrawerNotice(t("preview.backupFailed"));
    } finally {
      setChecking(false);
    }
  }

  return { checking, handleOnlineBackup, handleExportDiagnostics };
}
export function MaintenanceSettings({
  state,
}: {
  state: ReturnType<typeof useMaintenanceSettings>;
}) {
  const t = useTranslations();
  const { checking, handleOnlineBackup, handleExportDiagnostics } = state;
  return (
    <div className="space-y-4">
      <div className="space-y-2.5 rounded-panel border border-border bg-background/70 p-4">
        <p className="text-xs leading-relaxed text-muted-foreground">{t("settings.maintenance")}</p>
        <p className="text-xs leading-relaxed text-foreground">{t("preview.backupHelp")}</p>
        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            size="sm"
            loading={checking}
            disabled={checking}
            variant="primary"
            onClick={() => void handleOnlineBackup()}
          >
            {t("settings.createBackup")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void handleExportDiagnostics()}>
            {t("settings.export")}
          </Button>
        </div>
      </div>
    </div>
  );
}
