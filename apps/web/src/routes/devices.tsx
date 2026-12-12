import { AUTH_ROUTES, type AuthSession, type CloudDeviceSummary } from "@kipivo/auth";
import { createAuthClient } from "@kipivo/auth/client";
import { Badge, Button, EmptyState, Panel } from "@kipivo/ui/web";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";

export const Route = createFileRoute("/devices")({
  component: DevicesPage,
});

function DevicesPage() {
  const navigate = useNavigate();
  const [session, setSession] = useState<AuthSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [devices, setDevices] = useState<CloudDeviceSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load devices");
    } finally {
      setLoading(false);
    }
  }, [authClient]);

  useEffect(() => {
    void refreshDevices();
  }, [refreshDevices]);

  async function handleRevoke(deviceId: string) {
    setError(null);
    try {
      await authClient.revokeDevice(deviceId);
      await refreshDevices();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke device");
    }
  }

  return (
    <Panel
      title="Registered Devices & Lost-Device Revocation"
      description="Revoking a device immediately invalidates cloud relay credentials and triggers local Core blocklisting."
      actions={
        session ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={loading}
            onClick={() => void refreshDevices()}
          >
            {loading ? "Refreshing..." : "Refresh"}
          </Button>
        ) : null
      }
    >
      {error && <p className="mb-3 text-xs text-rose-500">{error}</p>}

      {loading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">Loading devices...</p>
      ) : !session ? (
        <EmptyState
          title="Sign in to manage your devices"
          text="Sign in with your Kipivo Cloud account to view paired Desktop, CLI, and Mobile devices or revoke lost hardware."
          action={
            <Button
              size="sm"
              variant="primary"
              onClick={() => void navigate({ to: AUTH_ROUTES.signIn })}
            >
              Sign In
            </Button>
          }
        />
      ) : devices.length === 0 ? (
        <EmptyState
          title="No paired devices yet"
          text="Run `kipivo auth login` in your terminal or sign in from Kipivo Desktop—your device will appear here automatically."
          action={
            <Button size="sm" variant="secondary" onClick={() => void refreshDevices()}>
              Check Again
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
