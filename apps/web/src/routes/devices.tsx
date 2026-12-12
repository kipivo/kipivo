import { useTranslations } from "@kipivo/i18n/web";
import { AUTH_ROUTES, type AuthSession, type CloudDeviceSummary } from "@kipivo/auth";
import { createAuthClient } from "@kipivo/auth/client";
import { Badge, Button, EmptyState, Panel } from "@kipivo/ui/web";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";

export const Route = createFileRoute("/devices")({
  component: DevicesPage,
});

function DevicesPage() {
  const t = useTranslations();
  const navigate = useNavigate();
  const [session, setSession] = useState<AuthSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [devices, setDevices] = useState<CloudDeviceSummary[]>([]);
  const [error, setError] = useState<"devices.loadError" | "devices.revokeError" | null>(null);
  const authClient = useMemo(() => createAuthClient({ apiBaseUrl: "" }), []);

  const refreshDevices = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const current = await authClient.getSession();
      setSession(current);
      if (!current) {
        setDevices([]);
        return;
      }
      setDevices(await authClient.listDevices());
    } catch {
      setError("devices.loadError");
    } finally {
      setLoading(false);
    }
  }, [authClient]);

  useEffect(() => {
    void refreshDevices();
    const refresh = () => void refreshDevices();
    window.addEventListener("kipivo:auth-changed", refresh);
    return () => window.removeEventListener("kipivo:auth-changed", refresh);
  }, [refreshDevices]);

  async function handleRevoke(deviceId: string) {
    setError(null);
    try {
      await authClient.revokeDevice(deviceId);
      await refreshDevices();
    } catch {
      setError("devices.revokeError");
    }
  }

  return (
    <Panel
      title={t("devices.title")}
      description={t("devices.description")}
      actions={
        session ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={loading}
            onClick={() => void refreshDevices()}
          >
            {loading ? t("devices.refreshing") : t("common.refresh")}
          </Button>
        ) : null
      }
    >
      {error && <p className="mb-3 text-xs text-rose-500">{t(error)}</p>}

      {loading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("devices.loading")}</p>
      ) : !session ? (
        <EmptyState
          title={t("devices.login")}
          text={t("devices.loginText")}
          action={
            <Button
              size="sm"
              variant="primary"
              onClick={() => void navigate({ to: AUTH_ROUTES.signIn })}
            >
              {t("common.signIn")}
            </Button>
          }
        />
      ) : devices.length === 0 ? (
        <EmptyState
          title={t("devices.empty")}
          text={t("devices.emptyText")}
          action={
            <Button size="sm" variant="secondary" onClick={() => void refreshDevices()}>
              {t("devices.retry")}
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-2">
          {devices.map((dev) => (
            <div
              key={dev.deviceId}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border px-3.5 py-2.5"
            >
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <span>{dev.label}</span>
                  <Badge tone="info">{dev.surface}</Badge>
                </div>
                <div className="font-mono text-xs text-muted-foreground">
                  {dev.publicKeyFingerprint}
                </div>
              </div>
              {dev.revokedAt ? (
                <Badge tone="danger">{t("devices.revoked")}</Badge>
              ) : (
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => void handleRevoke(dev.deviceId)}
                >
                  {t("common.revoke")}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
