import type { CloudDeviceSummary } from "@kipivo/auth";
import { createAuthClient } from "@kipivo/auth/client";
import { tokens } from "@kipivo/ui/tokens";
import { Badge, Button, Panel } from "@kipivo/ui/web";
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
      actions={
        <Button size="sm" onClick={() => void refreshDevices()}>
          Refresh
        </Button>
      }
    >
      {error && (
        <p style={{ margin: "0 0 12px", color: tokens.color.danger, fontSize: "12px" }}>{error}</p>
      )}
      {devices.length === 0 ? (
        <p style={{ margin: 0, color: tokens.color.textSecondary, fontSize: "13px" }}>
          No registered devices loaded. Sign in and click Refresh to manage paired hosts and mobile
          devices.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {devices.map((dev) => (
            <div
              key={dev.deviceId}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "10px",
                border: `1px solid ${tokens.color.borderSubtle}`,
                borderRadius: tokens.radius.sm,
              }}
            >
              <div>
                <div style={{ fontWeight: 600, fontSize: "13px" }}>
                  {dev.label} ({dev.surface})
                </div>
                <div style={{ fontSize: "11px", color: tokens.color.textMuted }}>
                  {dev.publicKeyFingerprint}
                </div>
              </div>
              {dev.revokedAt ? (
                <Badge tone="danger">Revoked</Badge>
              ) : (
                <Button size="sm" variant="danger" onClick={() => void handleRevoke(dev.deviceId)}>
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
