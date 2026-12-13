import { SharedModelForm } from "./shared-model-form";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { KipivoClient } from "@kipivo/client";
import { Badge, Button } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useState } from "react";

export interface SettingsDrawerProps {
  userId: string;
  open: boolean;
  isTauri: boolean;
  connected: boolean;
  hostId: string;
  client: KipivoClient;
  onClose: () => void;
  onStatusMessage: (msg: string) => void;
}

type DrawerTab = "models" | "keys" | "mcp" | "pairing" | "maintenance";

type ProviderStatusItem = Awaited<ReturnType<KipivoClient["rpc"]["providers"]["list"]>>[number];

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
  const t = useTranslations();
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
      aria-label={t("settings.qr")}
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
  userId,
  open,
  isTauri,
  connected,
  hostId,
  client,
  onClose,
  onStatusMessage,
}: SettingsDrawerProps) {
  const t = useTranslations();
  const [tab, setTab] = useState<DrawerTab>("models");

  // Models / ProviderPool state
  const [providers, setProviders] = useState<ProviderStatusItem[]>([]);
  const [sharing, setSharing] = useState<string>();
  const [savingProfile, setSavingProfile] = useState(false);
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

  const [mcpEndpoint, setMcpEndpoint] = useState("");

  // Pairing ticket
  const [ticket, setTicket] = useState(() => buildPairingUri(hostId));
  const [drawerNotice, setDrawerNotice] = useState<string | null>(null);

  const loadSecrets = useCallback(async () => {
    if (!isTauri) return;
    try {
      const keys = await invoke<string[]>("kipivo_secret_list", { userId });
      setSecretKeys(keys);
    } catch {
      setSecretKeys([]);
    }
  }, [isTauri, userId]);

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
      setDrawerNotice(t("cockpit.modelsError"));
    }
  }, [client, connected, t]);

  useEffect(() => {
    if (!open) return;
    setDrawerNotice(null);
    setSharing(undefined);
    void loadProviders();
    void loadSecrets();
    void loadMcp();
  }, [open, loadProviders, loadSecrets, loadMcp]);

  if (!open) return null;

  function keyUsers(key: string) {
    return providers.filter((p) => p.secretKeyName === key).map((p) => p.name);
  }
  const affected = keyUsers(secretName.trim());

  async function handleAddProviderProfile() {
    if (!connected || savingProfile || !providers.length) return;
    const name = newProfileName.trim();
    const modelId = newModelId.trim();
    const baseUrl = newBaseUrl.trim();
    if (!name || !modelId || providers.some((p) => p.name === name)) {
      setDrawerNotice(t("settings.invalidProfile"));
      return;
    }
    if (
      (newProviderKind === "openai-compatible" && !baseUrl) ||
      (baseUrl && (!URL.canParse(baseUrl) || !/^https?:\/\//.test(baseUrl)))
    ) {
      setDrawerNotice(t("settings.invalidUrl"));
      return;
    }
    setSavingProfile(true);
    try {
      const secretKeyName = baseUrl
        ? `provider.custom.${crypto.randomUUID()}`
        : `provider.${newProviderKind}.api_key`;
      const nextProfiles = [
        ...providers.map(({ hasApiKey: _has, modelRevision: _revision, ...rest }) => rest),
        {
          name,
          provider: newProviderKind,
          modelId,
          ...(baseUrl ? { baseUrl } : {}),
          secretKeyName,
          priority: 30,
        },
      ];
      await client.rpc.providers.save({ profiles: nextProfiles });
      setNewProfileName("");
      setNewModelId("");
      setNewBaseUrl("");
      setDrawerNotice(t("settings.saved"));
      await loadProviders();
    } catch {
      setDrawerNotice(t("settings.profileError"));
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleTestProvider(profileName: string) {
    if (!connected) return;
    const res = await client.rpc.providers.test({ profileName });
    setDrawerNotice(`${res.ok ? "✓" : "✕"} ${res.profileName} (${res.modelId}): ${res.detail}`);
  }

  async function handleSaveSecret() {
    if (!secretName.trim() || !secretValue.trim()) return;
    if (!isTauri) {
      setDrawerNotice(t("settings.native"));
      return;
    }
    try {
      await invoke("kipivo_secret_set", {
        userId,
        key: secretName.trim(),
        value: secretValue.trim(),
      });
      setSecretValue("");
      await Promise.all([loadSecrets(), loadProviders()]);
      setDrawerNotice(t("settings.stored", { name: secretName.trim() }));
    } catch (err) {
      setDrawerNotice(err instanceof Error ? err.message : t("settings.saveError"));
    }
  }

  async function handleDeleteSecret(key: string) {
    if (!isTauri) return;
    const users = keyUsers(key);
    if (
      users.length > 1 &&
      !window.confirm(t("settings.confirmSharedDelete", { names: users.join(", ") }))
    )
      return;
    try {
      await invoke("kipivo_secret_delete", { userId, key });
      await Promise.all([loadSecrets(), loadProviders()]);
      setDrawerNotice(t("settings.deleted", { name: key }));
    } catch {
      setDrawerNotice(t("settings.deleteError"));
    }
  }

  async function handleRegisterMcp() {
    if (!mcpId.trim() || !mcpEndpoint.trim()) return;
    if (!connected) {
      setDrawerNotice(t("settings.connectMcp"));
      return;
    }
    try {
      const res = await client.rpc.mcp.register({
        serverId: mcpId.trim(),
        transport: "http_sse",
        endpoint: mcpEndpoint.trim(),
        readOnlyByDefault: true,
        discover: false,
      });
      setMcpId("");
      setMcpEndpoint("");
      await loadMcp();
      setDrawerNotice(t("settings.registered", { server: res.serverId }));
    } catch (err) {
      setDrawerNotice(err instanceof Error ? err.message : t("settings.registerError"));
    }
  }

  async function handleRemoveMcp(serverId: string) {
    if (!connected) return;
    await client.rpc.mcp.remove({ serverId }).catch(() => {});
    await loadMcp();
    setDrawerNotice(t("settings.removed", { server: serverId }));
  }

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

  const [checking, setChecking] = useState(false);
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

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-lg flex-col border-l border-border bg-card shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-foreground">{t("settings.title")}</h2>
            <p className="text-xs text-muted-foreground">
              {t("setup.hostId")} {hostId}
            </p>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose}>
            {t("settings.close")}
          </Button>
        </div>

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
              <p className="text-xs text-muted-foreground">{t("settings.profiles")}</p>
              <div className="space-y-2">
                {providers.map((p) => (
                  <div key={p.name} className="rounded-md border border-border px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <div className="min-w-0 flex-1 basis-36 break-words">
                        <strong>{p.name}</strong>{" "}
                        <Badge tone={p.hasApiKey ? "success" : "warning"}>
                          {p.hasApiKey ? t("settings.ready") : t("settings.noKey")}
                        </Badge>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {p.provider} · {p.modelId}
                        </div>
                        {p.secretKeyName && keyUsers(p.secretKeyName).length > 1 && (
                          <span className="text-xs text-muted-foreground">
                            {t("settings.keyShared", { count: keyUsers(p.secretKeyName).length })}
                          </span>
                        )}
                      </div>
                      {p.secretKeyName && p.hasApiKey && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={!connected || savingProfile}
                          aria-expanded={sharing === p.modelRevision}
                          onClick={() => {
                            setDrawerNotice(null);
                            setSharing(sharing === p.modelRevision ? undefined : p.modelRevision);
                          }}
                        >
                          {t("settings.addModel")}
                        </Button>
                      )}
                      {p.secretKeyName && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setSecretValue("");
                            setSecretName(p.secretKeyName!);
                            setDrawerNotice(t("settings.keyFor", { profile: p.name }));
                            setTab("keys");
                          }}
                        >
                          {t("settings.setKey")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void handleTestProvider(p.name)}
                      >
                        {t("settings.test")}
                      </Button>
                    </div>
                    {sharing === p.modelRevision && connected && (
                      <SharedModelForm
                        source={p}
                        providers={providers}
                        rpc={client.rpc}
                        onClose={() => setSharing(undefined)}
                        onAdded={async () => {
                          setSharing(undefined);
                          setDrawerNotice(t("settings.saved"));
                          await loadProviders();
                        }}
                      />
                    )}
                  </div>
                ))}
              </div>
              <div className="space-y-2 border-t border-border pt-3">
                <span className="text-xs font-semibold text-muted-foreground">
                  {t("settings.custom")}
                </span>
                <input
                  type="text"
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  placeholder={t("settings.profile")}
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
                  <option value="openai-compatible">{t("settings.compatible")}</option>
                </select>
                <input
                  type="text"
                  value={newModelId}
                  onChange={(e) => setNewModelId(e.target.value)}
                  placeholder={t("settings.model")}
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs"
                />
                <input
                  type="text"
                  value={newBaseUrl}
                  onChange={(e) => setNewBaseUrl(e.target.value)}
                  placeholder={t(
                    newProviderKind === "openai-compatible"
                      ? "settings.requiredUrl"
                      : "settings.url",
                  )}
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs"
                />
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!providers.length || savingProfile || !!sharing}
                  onClick={() => void handleAddProviderProfile()}
                >
                  {t("settings.add")}
                </Button>
              </div>
            </div>
          )}

          {tab === "keys" && (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">
                {t.rich("settings.vault", { code: (children) => <code>{children}</code> })}
              </p>
              <div className="space-y-2">
                <input
                  type="text"
                  value={secretName}
                  onChange={(e) => setSecretName(e.target.value)}
                  placeholder="provider.openai.api_key"
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs"
                />
                {affected.length > 1 && (
                  <p className="break-words text-xs text-muted-foreground">
                    {t("settings.sharedWarning", { names: affected.join(", ") })}
                  </p>
                )}
                <input
                  type="password"
                  value={secretValue}
                  onChange={(e) => setSecretValue(e.target.value)}
                  placeholder={t("settings.key")}
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs"
                />
                <Button size="sm" variant="primary" onClick={() => void handleSaveSecret()}>
                  {t("settings.save")}
                </Button>
              </div>
              <div className="space-y-1.5 border-t border-border pt-3">
                <span className="text-xs font-semibold text-muted-foreground">
                  {t("settings.keyCount", { count: secretKeys.length })}
                </span>
                {secretKeys.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t("settings.empty")}</p>
                ) : (
                  secretKeys.map((key) => (
                    <div
                      key={key}
                      className="flex items-center justify-between rounded-md border border-border px-2.5 py-1.5 text-xs"
                    >
                      <div className="min-w-0 break-all">
                        <code className="font-mono">{key}</code>
                        <p className="text-muted-foreground">{keyUsers(key).join(" · ")}</p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleDeleteSecret(key)}
                      >
                        {t("settings.remove")}
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === "mcp" && (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">{t("settings.policy")}</p>
              <div className="space-y-2">
                <input
                  type="text"
                  value={mcpId}
                  onChange={(e) => setMcpId(e.target.value)}
                  placeholder={t("settings.server")}
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-xs"
                />
                <span>HTTP / SSE JSON-RPC 2.0</span>
                <input
                  type="text"
                  value={mcpEndpoint}
                  onChange={(e) => setMcpEndpoint(e.target.value)}
                  placeholder="http://127.0.0.1:8000/mcp"
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs"
                />
                <Button size="sm" variant="primary" onClick={() => void handleRegisterMcp()}>
                  {t("settings.register")}
                </Button>
              </div>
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
                      {t("settings.remove")}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "pairing" && (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">{t("settings.scan")}</p>
              <div className="flex items-center gap-4">
                <PairingMatrixSvg value={ticket.uri} />
                <div className="space-y-2 text-xs">
                  <div>
                    <span className="text-muted-foreground">{t("settings.code")}</span>{" "}
                    <strong className="font-mono text-sm">{ticket.code}</strong>
                  </div>
                  <div className="text-muted-foreground">
                    {t("settings.expires", { time: new Date(ticket.expiresAt) })}
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        void navigator.clipboard?.writeText(ticket.uri);
                        setDrawerNotice(t("settings.copied"));
                      }}
                    >
                      {t("settings.copy")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setTicket(buildPairingUri(hostId))}
                    >
                      {t("settings.rotate")}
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
              <p className="text-xs text-muted-foreground">{t("settings.maintenance")}</p>
              <p className="text-xs">{t("preview.backupHelp")}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={checking}
                  variant="primary"
                  onClick={() => void handleOnlineBackup()}
                >
                  {t("settings.createBackup")}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleExportDiagnostics()}
                >
                  {t("settings.export")}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
