import { useLocale, useTranslations } from "@kipivo/i18n/web";
import { AUTH_ROUTES, type CloudDeviceSummary } from "@kipivo/auth";
import { useAccount } from "../stores/account-provider";
import { useStore } from "zustand";
import { Alert, Badge, Button, Dialog, EmptyState, Panel } from "@kipivo/ui/web";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

export const Route = createFileRoute("/devices")({
  component: DevicesPage,
});

function DevicesPage() {
  const t = useTranslations();
  const { locale } = useLocale();
  const navigate = useNavigate();
  const { store, refresh: refreshDevices, revoke: handleRevoke } = useAccount();
  const { session, loading, devices, error, revoking } = useStore(store);
  const [confirming, setConfirming] = useState<CloudDeviceSummary | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const surfaceLabel = (surface: CloudDeviceSummary["surface"]) => t(`auth.${surface}`);
  const formatTimestamp = (iso: string) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  };

  async function confirmRevoke() {
    if (!confirming) return;
    const target = confirming;
    setNotice(null);
    const ok = await handleRevoke(target.deviceId);
    setConfirming(null);
    if (ok) {
      setNotice(t("devices.revokedNotice", { label: target.label }));
    }
  }

  const initialLoading = loading && devices.length === 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {t("devices.title")}
          </h1>
          <p className="text-sm text-muted-foreground">{t("devices.description")}</p>
        </div>
        {session && (
          <Button
            size="sm"
            variant="secondary"
            loading={loading}
            disabled={loading}
            onClick={() => {
              setNotice(null);
              void refreshDevices();
            }}
          >
            {loading ? t("devices.refreshing") : t("common.refresh")}
          </Button>
        )}
      </div>

      <Panel>
        {error && (
          <Alert tone="error" className="mb-4 text-xs">
            {t(error)}
          </Alert>
        )}
        {notice && !error && (
          <Alert tone="info" className="mb-4 text-xs">
            {notice}
          </Alert>
        )}

        {initialLoading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("devices.loading")}</p>
        ) : !session && error === "devices.loadError" ? (
          <EmptyState
            title={t("devices.loadError")}
            text={t("devices.description")}
            action={
              <Button size="sm" variant="secondary" onClick={() => void refreshDevices()}>
                {t("devices.retry")}
              </Button>
            }
          />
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
            text={t.rich("devices.emptyText", {
              code: (chunks) => (
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">
                  {chunks}
                </code>
              ),
            })}
            action={
              <Button size="sm" variant="secondary" onClick={() => void refreshDevices()}>
                {t("devices.retry")}
              </Button>
            }
          />
        ) : (
          <div className="flex flex-col gap-2.5">
            {devices.map((dev) => {
              const isRevoking = revoking.has(dev.deviceId);
              return (
                <div
                  key={dev.deviceId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-border bg-background/70 px-4 py-3 transition-colors hover:bg-muted/35"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
                      <span>{dev.label}</span>
                      <Badge tone="info" size="sm">
                        {surfaceLabel(dev.surface)}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                      <span className="font-mono">{dev.publicKeyFingerprint}</span>
                      {dev.lastSeenAt && (
                        <span>
                          {t("devices.lastSeen", { time: formatTimestamp(dev.lastSeenAt) })}
                        </span>
                      )}
                    </div>
                  </div>
                  {dev.revokedAt ? (
                    <Badge tone="danger" dot>
                      {t("devices.revoked")}
                    </Badge>
                  ) : (
                    <Button
                      size="sm"
                      variant="destructive"
                      loading={isRevoking}
                      disabled={isRevoking}
                      onClick={() => {
                        setNotice(null);
                        setConfirming(dev);
                      }}
                    >
                      {t("common.revoke")}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      <Dialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open && (!confirming || !revoking.has(confirming.deviceId))) {
            setConfirming(null);
          }
        }}
        title={t("devices.confirmTitle")}
        closeLabel={t("common.cancel")}
      >
        {confirming && (
          <div className="space-y-4 text-sm">
            <p className="leading-relaxed text-muted-foreground">
              {t("devices.confirmText", {
                label: confirming.label,
                surface: surfaceLabel(confirming.surface),
              })}
            </p>
            <div className="rounded-control border border-border bg-muted/40 px-3 py-2 font-mono text-xs text-muted-foreground">
              {confirming.publicKeyFingerprint}
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                size="sm"
                variant="secondary"
                disabled={revoking.has(confirming.deviceId)}
                onClick={() => setConfirming(null)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                size="sm"
                variant="destructive"
                loading={revoking.has(confirming.deviceId)}
                disabled={revoking.has(confirming.deviceId)}
                onClick={() => void confirmRevoke()}
              >
                {t("devices.confirmAction")}
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
