import { useCallback, useState } from "react";
import { useTranslations } from "@kipivo/i18n/desktop";
import { removeServer } from "../../lib/mcp-server";
import type { KipivoClient } from "@kipivo/client";
import { Alert, Badge, Button, TextField } from "@kipivo/ui/web";
import type { DrawerNotice } from "./settings-dialog";
type McpSummary = Awaited<ReturnType<KipivoClient["rpc"]["mcp"]["list"]>>;
export function useMcpSettings({
  client,
  connected,
  setDrawerNotice,
}: {
  connected: boolean;
  client: KipivoClient;
  setDrawerNotice: (notice: DrawerNotice) => void;
}) {
  const t = useTranslations();
  const [mcpFailed, setMcpFailed] = useState(false);
  const [mcpData, setMcpData] = useState<McpSummary>({ servers: [], tools: [] });
  const [removing, setRemoving] = useState<string>();
  const [mcpId, setMcpId] = useState("");

  const [mcpEndpoint, setMcpEndpoint] = useState("");
  const [registering, setRegistering] = useState(false);
  const loadMcp = useCallback(async () => {
    if (!connected) return;
    try {
      const data = await client.rpc.mcp.list();
      setMcpFailed(false);
      setMcpData(data);
    } catch {
      setMcpFailed(true);
    }
  }, [client, connected]);

  function clear() {
    setMcpId("");
    setMcpEndpoint("");
  }
  async function handleRegisterMcp() {
    if (!mcpId.trim() || !mcpEndpoint.trim()) return;
    if (!connected) {
      setDrawerNotice({ tone: "error", text: t("settings.connectMcp") });
      return;
    }
    if (registering) return;
    setRegistering(true);
    try {
      const res = await client.rpc.mcp.register({
        serverId: mcpId.trim(),
        transport: "http_sse",
        endpoint: mcpEndpoint.trim(),
        readOnlyByDefault: true,
        discover: false,
      });
      clear();
      await loadMcp();
      setDrawerNotice({
        tone: "success",
        text: t("settings.registered", { server: res.serverId }),
      });
    } catch {
      setDrawerNotice({ tone: "error", text: t("settings.registerError") });
    } finally {
      setRegistering(false);
    }
  }

  async function handleRemoveMcp(serverId: string) {
    if (!connected || removing) return;
    setRemoving(serverId);
    setDrawerNotice(null);
    try {
      const removed = await removeServer(() => client.rpc.mcp.remove({ serverId }), loadMcp);
      setDrawerNotice({
        tone: removed ? "success" : "info",
        text: removed ? t("settings.removed", { server: serverId }) : t("settings.missingServer"),
      });
    } catch {
      setDrawerNotice({ tone: "error", text: t("settings.removeFailed") });
    } finally {
      setRemoving(undefined);
    }
  }

  return {
    mcpId,
    setMcpId,
    mcpEndpoint,
    setMcpEndpoint,
    registering,
    mcpFailed,
    mcpData,
    removing,
    loadMcp,
    connected,
    handleRegisterMcp,
    handleRemoveMcp,
    clear,
    dirty: Boolean(mcpId || mcpEndpoint),
  };
}
export function McpSettings({ state }: { state: ReturnType<typeof useMcpSettings> }) {
  const {
    mcpId,
    setMcpId,
    mcpEndpoint,
    setMcpEndpoint,
    registering,
    mcpFailed,
    mcpData,
    removing,
    loadMcp,
    connected,
    handleRegisterMcp,
    handleRemoveMcp,
  } = state;
  const t = useTranslations();
  return (
    <div className="space-y-4">
      <p className="text-xs leading-relaxed text-muted-foreground">{t("settings.policy")}</p>
      {mcpFailed && (
        <Alert tone="error" className="flex items-center justify-between gap-2 text-xs">
          <span>{t("settings.mcpLoadFailed")}</span>
          <Button variant="ghost" size="sm" onClick={() => void loadMcp()}>
            {t("common.refresh")}
          </Button>
        </Alert>
      )}
      <form
        className="space-y-3 rounded-panel border border-border bg-background/70 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void handleRegisterMcp();
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <Badge size="sm" tone="neutral">
            HTTP / SSE JSON-RPC 2.0
          </Badge>
        </div>
        <TextField
          type="text"
          disabled={registering}
          value={mcpId}
          onChange={(e) => setMcpId(e.target.value)}
          label={t("settings.server")}
        />
        <TextField
          type="text"
          disabled={registering}
          value={mcpEndpoint}
          onChange={(e) => setMcpEndpoint(e.target.value)}
          label={t("settings.mcpAddress")}
          placeholder="http://127.0.0.1:8000/mcp"
        />
        <Button
          type="submit"
          size="sm"
          variant="primary"
          loading={registering}
          disabled={!mcpId.trim() || !mcpEndpoint.trim()}
        >
          {t("settings.register")}
        </Button>
      </form>
      <div className="space-y-2 border-t border-border pt-3">
        <span className="text-xs font-semibold text-muted-foreground">
          {t("settings.servers", {
            servers: mcpData.servers.length,
            tools: mcpData.tools.length,
          })}
        </span>
        {mcpData.servers.map((srv) => (
          <div
            key={srv.serverId}
            className="flex items-center justify-between gap-2 rounded-control border border-border bg-background/70 px-3 py-2 text-xs"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <strong className="truncate">{srv.serverId}</strong>
                <Badge size="sm" tone="info">
                  {srv.transport}
                </Badge>
              </div>
              <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                {srv.endpoint}
              </div>
            </div>
            <Button
              size="sm"
              variant="ghost"
              loading={removing === srv.serverId}
              disabled={!connected || !!removing}
              onClick={() => void handleRemoveMcp(srv.serverId)}
            >
              {t("settings.remove")}
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
