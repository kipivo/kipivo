import { MobilePairing } from "./mobile-pairing";
import { removeServer } from "../../lib/mcp-server";
import { SharedModelForm } from "./shared-model-form";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { KipivoClient } from "@kipivo/client";
import {
  Badge,
  Button,
  Drawer,
  SettingsLayout,
  TextField,
  SecretField,
  Select,
  UnsavedChangesDialog,
} from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";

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

  // Models / ProviderPool state
  const [providers, setProviders] = useState<ProviderStatusItem[]>([]);
  const [sharing, setSharing] = useState<string>();
  const [testing, setTesting] = useState<string>();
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
  const [mcpFailed, setMcpFailed] = useState(false);
  const [mcpData, setMcpData] = useState<McpSummary>({ servers: [], tools: [] });
  const [removing, setRemoving] = useState<string>();
  const [mcpId, setMcpId] = useState("");

  const [mcpEndpoint, setMcpEndpoint] = useState("");

  const [checking, setChecking] = useState(false);
  const [savingSecret, setSavingSecret] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [leaving, setLeaving] = useState<{
    tab: DrawerTab | "close";
    keyName?: string;
    profile?: string;
  }>();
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
      setMcpFailed(false);
      setMcpData(data);
    } catch {
      setMcpFailed(true);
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

  function clear() {
    setNewProfileName("");
    setNewProviderKind("openai-compatible");
    setNewModelId("");
    setNewBaseUrl("");
    setSecretName("provider.openai.api_key");
    setSecretValue("");
    setMcpId("");
    setMcpEndpoint("");
    setSharing(undefined);
    setLeaving(undefined);
    setDrawerNotice(null);
  }
  useEffect(() => {
    if (!open) clear();
  }, [open]);
  function go(next: NonNullable<typeof leaving>, discard = false) {
    if (next.tab === tab || savingProfile || savingSecret || registering) return;
    if (
      !discard &&
      (newProfileName ||
        newModelId ||
        newBaseUrl ||
        newProviderKind !== "openai-compatible" ||
        secretValue ||
        mcpId ||
        mcpEndpoint ||
        sharing)
    ) {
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
      setNewProviderKind("openai-compatible");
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
    if (!connected || testing) return;
    setTesting(profileName);
    try {
      const res = await client.rpc.providers.test({ profileName });
      setDrawerNotice(`${res.ok ? "✓" : "✕"} ${res.profileName} (${res.modelId}): ${res.detail}`);
    } catch {
      setDrawerNotice(t("settings.testFailed"));
    } finally {
      setTesting(undefined);
    }
  }

  async function handleSaveSecret() {
    if (!secretName.trim() || !secretValue.trim()) return;
    if (!isTauri) {
      setDrawerNotice(t("settings.native"));
      return;
    }
    if (savingSecret) return;
    setSavingSecret(true);
    try {
      await invoke("kipivo_secret_set", {
        userId,
        key: secretName.trim(),
        value: secretValue.trim(),
      });
      setSecretValue("");
      await Promise.all([loadSecrets(), loadProviders()]);
      setDrawerNotice(t("settings.stored", { name: secretName.trim() }));
    } catch {
      setDrawerNotice(t("settings.saveError"));
    } finally {
      setSavingSecret(false);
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
      setMcpId("");
      setMcpEndpoint("");
      await loadMcp();
      setDrawerNotice(t("settings.registered", { server: res.serverId }));
    } catch {
      setDrawerNotice(t("settings.registerError"));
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
      setDrawerNotice(
        removed ? t("settings.removed", { server: serverId }) : t("settings.missingServer"),
      );
    } catch {
      setDrawerNotice(t("settings.removeFailed"));
    } finally {
      setRemoving(undefined);
    }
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
                          onClick={() =>
                            go({ tab: "keys", keyName: p.secretKeyName, profile: p.name })
                          }
                        >
                          {t("settings.setKey")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={!connected || !!testing}
                        loading={testing === p.name}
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
                <TextField
                  type="text"
                  disabled={savingProfile}
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  label={t("settings.profile")}
                />
                <Select
                  label={t("settings.providerType")}
                  disabled={savingProfile}
                  value={newProviderKind}
                  onChange={(value) => {
                    if (
                      value === "openai" ||
                      value === "anthropic" ||
                      value === "openai-compatible"
                    )
                      setNewProviderKind(value);
                  }}
                  options={[
                    { value: "openai", label: "OpenAI" },
                    { value: "anthropic", label: "Anthropic" },
                    { value: "openai-compatible", label: t("settings.compatible") },
                  ]}
                />
                <TextField
                  type="text"
                  disabled={savingProfile}
                  value={newModelId}
                  onChange={(e) => setNewModelId(e.target.value)}
                  label={t("settings.model")}
                />
                <TextField
                  type="text"
                  disabled={savingProfile}
                  value={newBaseUrl}
                  onChange={(e) => setNewBaseUrl(e.target.value)}
                  label={t(
                    newProviderKind === "openai-compatible"
                      ? "settings.requiredUrl"
                      : "settings.url",
                  )}
                />
                <Button
                  size="sm"
                  variant="primary"
                  disabled={
                    !providers.length ||
                    savingProfile ||
                    !!sharing ||
                    !newProfileName.trim() ||
                    !newModelId.trim() ||
                    (newProviderKind === "openai-compatible" && !newBaseUrl.trim())
                  }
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
                <TextField
                  type="text"
                  disabled={savingSecret}
                  value={secretName}
                  onChange={(e) => setSecretName(e.target.value)}
                  label={t("settings.secretName")}
                  placeholder="provider.openai.api_key"
                />
                {affected.length > 1 && (
                  <p className="break-words text-xs text-muted-foreground">
                    {t("settings.sharedWarning", { names: affected.join(", ") })}
                  </p>
                )}
                <SecretField
                  disabled={savingSecret}
                  label={t("settings.key")}
                  value={secretValue}
                  onChange={(e) => setSecretValue(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="primary"
                  loading={savingSecret}
                  disabled={!secretName.trim() || !secretValue.trim()}
                  onClick={() => void handleSaveSecret()}
                >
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
              {mcpFailed && (
                <div role="alert">
                  {t("settings.mcpLoadFailed")}{" "}
                  <Button variant="ghost" size="sm" onClick={() => void loadMcp()}>
                    {t("common.refresh")}
                  </Button>
                </div>
              )}
              <div className="space-y-2">
                <TextField
                  type="text"
                  disabled={registering}
                  value={mcpId}
                  onChange={(e) => setMcpId(e.target.value)}
                  label={t("settings.server")}
                />
                <span>HTTP / SSE JSON-RPC 2.0</span>
                <TextField
                  type="text"
                  disabled={registering}
                  value={mcpEndpoint}
                  onChange={(e) => setMcpEndpoint(e.target.value)}
                  label={t("settings.mcpAddress")}
                  placeholder="http://127.0.0.1:8000/mcp"
                />
                <Button
                  size="sm"
                  variant="primary"
                  loading={registering}
                  disabled={!mcpId.trim() || !mcpEndpoint.trim()}
                  onClick={() => void handleRegisterMcp()}
                >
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
          )}

          {open && tab === "pairing" && (
            <MobilePairing apiBaseUrl={apiBaseUrl} accessToken={accessToken} />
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
