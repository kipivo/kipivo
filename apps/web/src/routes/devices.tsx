import type { CloudDeviceSummary } from "@kipivo/auth";
import { createAuthClient } from "@kipivo/auth/client";
import { Badge, Button, EmptyState, Panel } from "@kipivo/ui/web";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";

export const Route = createFileRoute("/devices")({
  component: DevicesPage,
});

function DevicesPage() {
  const [devices, setDevices] = useState<CloudDeviceSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const authClient = useMemo(() => createAuthClient({ apiBaseUrl: "" }), []);

  async function refreshDevices() {
    setError(null);
    try {
      setDevices(await authClient.listDevices());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load devices");
    }
  }

  async function handleRevoke(deviceId: string) {
    await authClient.revokeDevice(deviceId);
    await refreshDevices();
  }

  return (
    <Panel
      title="Registered Devices & Lost-Device Revocation"
      description="Revoking a device immediately invalidates cloud relay credentials and triggers local Core blocklisting."
      actions={
        <Button size="sm" variant="secondary" onClick={() => void refreshDevices()}>
          Refresh
        </Button>
      }
    >
      {error && <p className="mb-3 text-xs text-rose-500">{error}</p>}
      {devices.length === 0 ? (
        <EmptyState
          title="No registered devices loaded"
          text="Sign in and click Refresh to inspect paired Desktop, CLI, and Mobile devices."
          action={
            <Button size="sm" variant="primary" onClick={() => void refreshDevices()}>
              Load Devices
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-2">
          {devices.map((dev) => (
            <div
              key={dev.deviceId}
              className="flex items-center justify-between rounded-md border border-border px-3 py-2"
            >
              <div>
                <div className="text-sm font-semibold text-foreground">
                  {dev.label} ({dev.surface})
                </div>
                <div className="font-mono text-xs text-muted-foreground">
                  {dev.publicKeyFingerprint}
                </div>
              </div>
              {dev.revokedAt ? (
                <Badge tone="danger">Revoked</Badge>
              ) : (
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => void handleRevoke(dev.deviceId)}
                >
                  Revoke
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
