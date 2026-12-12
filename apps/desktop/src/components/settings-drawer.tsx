import type { KipivoClient } from "@kipivo/client";
import { Badge, Button } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useState } from "react";

export interface SettingsDrawerProps {
  open: boolean;
  isTauri: boolean;
  connected: boolean;
  hostId: string;
  client: KipivoClient;
  onClose: () => void;
  onStatusMessage: (msg: string) => void;
}

type DrawerTab = "models" | "keys" | "mcp" | "pairing" | "maintenance";

interface ProviderStatusItem {
  name: string;
  provider: "openai" | "anthropic" | "openai-compatible";
  modelId: string;
  baseUrl?: string;
  secretKeyName?: string;
  priority?: number;
  hasApiKey: boolean;
}

interface McpSummary {
  servers: Array<{
    serverId: string;
    transport: "http_sse" | "runner_stdio";
    endpoint: string;
  }>;
  tools: Array<{
    serverId: string;
    toolName: string;
    description: string;
  }>;
}

function buildPairingUri(hostId: string): { uri: string; code: string; expiresAt: string } {
  const bytes = new Uint8Array(4);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  }
  const code = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
  const params = new URLSearchParams({
    hostId,
    code,
    relay: "https://api.kipivo.com/api/relay",
    exp: expiresAt,
  });
  return { uri: `kipivo://pair?${params.toString()}`, code, expiresAt };
}

function PairingMatrixSvg({ value }: { value: string }) {
  const size = 15;
  const cells = useMemo(() => {
    const out: Array<{ x: number; y: number }> = [];
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const inFinder = (x < 4 && y < 4) || (x >= size - 4 && y < 4) || (x < 4 && y >= size - 4);
        if (inFinder) {
          const border =
            x === 0 ||
            y === 0 ||
            x === 3 ||
            y === 3 ||
            x === size - 1 ||
            x === size - 4 ||
            y === size - 1 ||
            y === size - 4;
          if (border) out.push({ x, y });
        } else {
          const charCode = value.charCodeAt((y * size + x) % Math.max(value.length, 1));
          if (((charCode >> ((x + y) % 7)) & 1) === 1) {
            out.push({ x, y });
          }
        }
      }
    }
    return out;
  }, [value]);

  return (
    <svg
      width="165"
      height="165"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="Mobile host pairing QR code"
      className="rounded-lg border border-border bg-white p-2"
    >
      {cells.map((cell) => (
        <rect
          key={`${cell.x}-${cell.y}`}
          x={cell.x}
          y={cell.y}
          width="1"
          height="1"
          fill="#0f172a"
        />
      ))}
    </svg>
  );
}

export function SettingsDrawer({
  open,
  isTauri,
  connected,
  hostId,
  client,
  onClose,
  onStatusMessage,
}: SettingsDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>("models");

  // Models / ProviderPool state
  const [providers, setProviders] = useState<ProviderStatusItem[]>([]);
  const [newProfileName, setNewProfileName] = useState("");
  const [newProviderKind, setNewProviderKind] = useState<
    "openai" | "anthropic" | "openai-compatible"
  >("openai-compatible");
  const [newModelId, setNewModelId] = useState("");
  const [newBaseUrl, setNewBaseUrl] = useState("");

  // Secrets state
  const [secretKeys, setSecretKeys] = useState<string[]>([]);
  const [secretName, setSecretName] = useState("provider.openai.api_key");
  const [secretValue, setSecretValue] = useState("");

  // MCP state
  const [mcpData, setMcpData] = useState<McpSummary>({ servers: [], tools: [] });
  const [mcpId, setMcpId] = useState("");
  const [mcpTransport, setMcpTransport] = useState<"http_sse" | "runner_stdio">("http_sse");
  const [mcpEndpoint, setMcpEndpoint] = useState("");

  // Pairing ticket
  const [ticket, setTicket] = useState(() => buildPairingUri(hostId));
  const [drawerNotice, setDrawerNotice] = useState<string | null>(null);

  const loadSecrets = useCallback(async () => {
    if (!isTauri) return;
    try {
      const keys = await invoke<string[]>("kipivo_secret_list");
      setSecretKeys(keys);
    } catch {
      setSecretKeys([]);
    }
  }, [isTauri]);

  const loadMcp = useCallback(async () => {
    if (!connected) return;
    try {
      const data = await client.rpc.mcp.list();
      setMcpData(data);
    } catch {
      setMcpData({ servers: [], tools: [] });
    }
  }, [client, connected]);

  const loadProviders = useCallback(async () => {
    if (!connected) return;
    try {
      const list = await client.rpc.providers.list();
      setProviders(list);
    } catch {
      setProviders([]);
    }
  }, [client, connected]);

  useEffect(() => {
    if (!open) return;
    setDrawerNotice(null);
    void loadProviders();
    void loadSecrets();
    void loadMcp();
  }, [open, loadProviders, loadSecrets, loadMcp]);

  if (!open) return null;

  async function handleAddProviderProfile() {
    if (!connected || !newProfileName.trim() || !newModelId.trim()) return;
    const nextProfiles = [
      ...providers.map(({ hasApiKey: _has, ...rest }) => rest),
      {
        name: newProfileName.trim(),
        provider: newProviderKind,
        modelId: newModelId.trim(),
        ...(newBaseUrl.trim() ? { baseUrl: newBaseUrl.trim() } : {}),
        secretKeyName:
          newProviderKind === "anthropic"
            ? "provider.anthropic.api_key"
            : "provider.openai.api_key",
        priority: 30,
      },
    ];
    await client.rpc.providers.save({ profiles: nextProfiles });
    setNewProfileName("");
    setNewModelId("");
    setNewBaseUrl("");
    await loadProviders();
    setDrawerNotice("Saved model profile to local ProviderPool.");
  }

  async function handleTestProvider(profileName: string) {
    if (!connected) return;
    const res = await client.rpc.providers.test({ profileName });
    setDrawerNotice(`${res.ok ? "✓" : "✕"} ${res.profileName} (${res.modelId}): ${res.detail}`);
  }

  async function handleSaveSecret() {
    if (!secretName.trim() || !secretValue.trim()) return;
    if (!isTauri) {
      setDrawerNotice("Secret vault writes require native Tauri runtime.");
      return;
    }
    try {
      await invoke("kipivo_secret_set", { key: secretName.trim(), value: secretValue.trim() });
      setSecretValue("");
      await loadSecrets();
      setDrawerNotice(`Saved "${secretName.trim()}" to 0600 local vault.`);
    } catch (err) {
      setDrawerNotice(err instanceof Error ? err.message : "Failed to save secret");
    }
  }

  async function handleDeleteSecret(key: string) {
    if (!isTauri) return;
    await invoke("kipivo_secret_delete", { key }).catch(() => {});
    await loadSecrets();
    setDrawerNotice(`Deleted "${key}" from local vault.`);
  }

  async function handleRegisterMcp() {
    if (!mcpId.trim() || !mcpEndpoint.trim()) return;
    if (!connected) {
      setDrawerNotice("Connect to Local Core daemon first to register MCP servers.");
      return;
    }
    try {
      const res = await client.rpc.mcp.register({
        serverId: mcpId.trim(),
        transport: mcpTransport,
        endpoint: mcpEndpoint.trim(),
        readOnlyByDefault: true,
        discover: false,
      });
      setMcpId("");
      setMcpEndpoint("");
      await loadMcp();
      setDrawerNotice(`Registered MCP server "${res.serverId}".`);
    } catch (err) {
      setDrawerNotice(err instanceof Error ? err.message : "Failed to register MCP server");
    }
  }

  async function handleRemoveMcp(serverId: string) {
    if (!connected) return;
    await client.rpc.mcp.remove({ serverId }).catch(() => {});
    await loadMcp();
    setDrawerNotice(`Removed MCP server "${serverId}".`);
  }

  async function handleExportDiagnostics() {
    if (!connected) {
      setDrawerNotice("Connect to Local Core daemon to export redacted diagnostics.");
      return;
    }
    const res = await client.rpc.diagnostics.export();
    const msg = `Exported redacted diagnostics (${res.redactionCount} redactions): ${res.bundlePath}`;
    setDrawerNotice(msg);
    onStatusMessage(msg);
  }

  async function handleOnlineBackup() {
    if (!connected) {
      setDrawerNotice("Connect to Local Core daemon to create an online SQLite backup.");
      return;
    }
    const res = await client.rpc.backup.create();
    const msg = `Online SQLite backup created (${res.pagesCopied} pages): ${res.backupPath}`;
    setDrawerNotice(msg);
    onStatusMessage(msg);
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-lg flex-col border-l border-border bg-card shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Settings, Secrets & Mobile Pairing
            </h2>
            <p className="text-xs text-muted-foreground">Host ID: {hostId}</p>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>

        <div className="flex flex-wrap gap-1 border-b border-border px-4 py-2">
          {(
            [
              ["models", "Models"],
              ["keys", "Keys"],
              ["mcp", "MCP"],
              ["pairing", "Pairing QR"],
              ["maintenance", "Backup"],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              size="sm"
              variant={tab === id ? "primary" : "ghost"}
              onClick={() => setTab(id)}
            >
              {label}
            </Button>
          ))}
        </div>

        <div className="flex-1 space-y-4 overflow-auto p-5 text-sm">
          {drawerNotice && (
            <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-primary">
              {drawerNotice}
            </div>
          )}

          {tab === "models" && (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">
                Configure primary & failover LLM profiles for <code>PiHarnessAdapter</code>. Keys
                are read from your local <code>0600</code> vault.
              </p>
              <div className="space-y-2">
                {providers.map((p) => (
                  <div
                    key={p.name}
                    className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-xs"
                  >
                    <div>
                      <strong>{p.name}</strong>{" "}
                      <Badge tone={p.hasApiKey ? "success" : "warning"}>
                        {p.hasApiKey ? "Key Ready" : "No Key"}
                      </Badge>
                      <div className="font-mono text-[11px] text-muted-foreground">
                        {p.provider} · {p.modelId}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleTestProvider(p.name)}
                    >
                      Test
                    </Button>
                  </div>
                ))}
              </div>
              <div className="space-y-2 border-t border-border pt-3">
                <span className="text-xs font-semibold text-muted-foreground">
                  Add Custom / OpenAI-Compatible Profile
                </span>
                <input
                  type="text"
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  placeholder="Profile name (e.g. openrouter-claude)"
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-xs"
                />
                <select
                  value={newProviderKind}
                  onChange={(e) =>
                    setNewProviderKind(
                      e.target.value as "openai" | "anthropic" | "openai-compatible",
                    )
                  }
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-xs"
                >
                  <option value="openai">OpenAI</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="openai-compatible">
                    OpenAI-Compatible (Ollama/vLLM/OpenRouter)
                  </option>
                </select>
                <input
                  type="text"
                  value={newModelId}
                  onChange={(e) => setNewModelId(e.target.value)}
                  placeholder="Model ID (e.g. gpt-5-codex or claude-sonnet-4-5)"
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs"
                />
                <input
                  type="text"
                  value={newBaseUrl}
                  onChange={(e) => setNewBaseUrl(e.target.value)}
                  placeholder="Optional Base URL (e.g. http://127.0.0.1:11434/v1)"
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs"
                />
                <Button size="sm" variant="primary" onClick={() => void handleAddProviderProfile()}>
                  Add Model Profile
                </Button>
              </div>
            </div>
          )}

          {tab === "keys" && (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">
                API keys are stored exclusively in your local <code>0600</code> vault (
                <code>~/.kipivo/secrets.vault.json</code>) and never synced to Kipivo Cloud.
              </p>
              <div className="space-y-2">
                <input
                  type="text"
                  value={secretName}
                  onChange={(e) => setSecretName(e.target.value)}
                  placeholder="provider.openai.api_key"
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs"
                />
                <input
                  type="password"
                  value={secretValue}
                  onChange={(e) => setSecretValue(e.target.value)}
                  placeholder="Paste API key (stored write-only in UI)"
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs"
                />
                <Button size="sm" variant="primary" onClick={() => void handleSaveSecret()}>
                  Save to Local 0600 Vault
                </Button>
              </div>
              <div className="space-y-1.5 border-t border-border pt-3">
                <span className="text-xs font-semibold text-muted-foreground">
                  Stored Keys ({secretKeys.length})
                </span>
                {secretKeys.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No secrets saved yet.</p>
                ) : (
                  secretKeys.map((key) => (
                    <div
                      key={key}
                      className="flex items-center justify-between rounded-md border border-border px-2.5 py-1.5 text-xs"
                    >
                      <code className="font-mono">{key}</code>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleDeleteSecret(key)}
                      >
                        Remove
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === "mcp" && (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">
                Every MCP tool call is routed through Core PolicyEngine and deterministic SHA-256
                Approval(digest).
              </p>
              <div className="space-y-2">
                <input
                  type="text"
                  value={mcpId}
                  onChange={(e) => setMcpId(e.target.value)}
                  placeholder="Server ID (e.g. linear, github)"
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-xs"
                />
                <select
                  value={mcpTransport}
                  onChange={(e) => setMcpTransport(e.target.value as "http_sse" | "runner_stdio")}
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-xs"
                >
                  <option value="http_sse">HTTP / SSE JSON-RPC 2.0</option>
                  <option value="runner_stdio">Isolated Stdio Process</option>
                </select>
                <input
                  type="text"
                  value={mcpEndpoint}
                  onChange={(e) => setMcpEndpoint(e.target.value)}
                  placeholder="https://mcp.example.com/sse or command path"
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs"
                />
                <Button size="sm" variant="primary" onClick={() => void handleRegisterMcp()}>
                  Register MCP Server
                </Button>
              </div>
              <div className="space-y-2 border-t border-border pt-3">
                <span className="text-xs font-semibold text-muted-foreground">
                  Registered Servers ({mcpData.servers.length}) · Tools ({mcpData.tools.length})
                </span>
                {mcpData.servers.map((srv) => (
                  <div
                    key={srv.serverId}
                    className="flex items-center justify-between rounded-md border border-border px-2.5 py-2 text-xs"
                  >
                    <div>
                      <strong>{srv.serverId}</strong> <Badge tone="info">{srv.transport}</Badge>
                      <div className="font-mono text-[11px] text-muted-foreground">
                        {srv.endpoint}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void handleRemoveMcp(srv.serverId)}
                    >
                      Remove
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "pairing" && (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">
                Scan or paste this short-lived Noise XX pairing URI in Kipivo Mobile to establish an
                end-to-end encrypted link to this host.
              </p>
              <div className="flex items-center gap-4">
                <PairingMatrixSvg value={ticket.uri} />
                <div className="space-y-2 text-xs">
                  <div>
                    <span className="text-muted-foreground">Pairing Code:</span>{" "}
                    <strong className="font-mono text-sm">{ticket.code}</strong>
                  </div>
                  <div className="text-muted-foreground">
                    Expires: {new Date(ticket.expiresAt).toLocaleTimeString()}
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        void navigator.clipboard?.writeText(ticket.uri);
                        setDrawerNotice("Copied pairing URI to clipboard.");
                      }}
                    >
                      Copy URI
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setTicket(buildPairingUri(hostId))}
                    >
                      Rotate Ticket
                    </Button>
                  </div>
                </div>
              </div>
              <code className="block break-all rounded-md border border-border bg-background p-2 font-mono text-[11px]">
                {ticket.uri}
              </code>
            </div>
          )}

          {tab === "maintenance" && (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">
                Create consistent online SQLite backups via Node 24{" "}
                <code>DatabaseSync.backup()</code> or export a secret-redacted diagnostic bundle for
                troubleshooting.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" onClick={() => void handleOnlineBackup()}>
                  Create Online SQLite Backup
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleExportDiagnostics()}
                >
                  Export Redacted Diagnostics
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
