import { modelInputProps, SharedModelForm } from "./shared-model-form";
import { useCallback, useState } from "react";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { KipivoClient } from "@kipivo/client";
import { Badge, Button, TextField, Select } from "@kipivo/ui/web";
import type { DrawerNotice } from "./settings-dialog";
type ProviderStatusItem = Awaited<ReturnType<KipivoClient["rpc"]["providers"]["list"]>>[number];

export function useProviderSettings({
  connected,
  client,
  setDrawerNotice,
}: {
  connected: boolean;
  client: KipivoClient;
  setDrawerNotice: (notice: DrawerNotice) => void;
}) {
  const t = useTranslations();
  const [providers, setProviders] = useState<ProviderStatusItem[]>([]);
  const [sharing, setSharing] = useState<string>();
  const [sharingDirty, setSharingDirty] = useState(false);
  const [testing, setTesting] = useState<string>();
  const [savingProfile, setSavingProfile] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [newProviderKind, setNewProviderKind] = useState<
    "openai" | "anthropic" | "openai-compatible"
  >("openai-compatible");
  const [newModelId, setNewModelId] = useState("");
  const [newBaseUrl, setNewBaseUrl] = useState("");
  const loadProviders = useCallback(async () => {
    if (!connected) return;
    try {
      const list = await client.rpc.providers.list();
      setProviders(list);
    } catch {
      setProviders([]);
      setDrawerNotice({ tone: "error", text: t("cockpit.modelsError") });
    }
  }, [client, connected, setDrawerNotice, t]);
  function keyUsers(key: string) {
    return providers.filter((p) => p.secretKeyName === key).map((p) => p.name);
  }

  function clearProfile() {
    setNewProfileName("");
    setNewProviderKind("openai-compatible");
    setNewModelId("");
    setNewBaseUrl("");
  }
  function clear() {
    clearProfile();
    setSharing(undefined);
    setSharingDirty(false);
  }
  async function handleAddProviderProfile() {
    if (!connected || savingProfile || !providers.length) return;
    const name = newProfileName.trim();
    const modelId = newModelId.trim();
    const baseUrl = newBaseUrl.trim();
    if (!name || !modelId || providers.some((p) => p.name === name)) {
      setDrawerNotice({ tone: "error", text: t("settings.invalidProfile") });
      return;
    }
    if (
      (newProviderKind === "openai-compatible" && !baseUrl) ||
      (baseUrl && (!URL.canParse(baseUrl) || !/^https?:\/\//.test(baseUrl)))
    ) {
      setDrawerNotice({ tone: "error", text: t("settings.invalidUrl") });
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
      clearProfile();
      setDrawerNotice({ tone: "success", text: t("settings.saved") });
      await loadProviders();
    } catch {
      setDrawerNotice({ tone: "error", text: t("settings.profileError") });
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleRemoveProvider(profile: ProviderStatusItem) {
    if (!connected || savingProfile || testing || sharing) return;
    setSavingProfile(true);
    setDrawerNotice(null);
    try {
      const result = await client.rpc.providers.remove({
        profileName: profile.name,
        modelRevision: profile.modelRevision,
      });
      const messages = {
        removed: t("settings.profileRemoved", { name: profile.name }),
        stale: t("settings.profileChanged"),
        last: t("settings.lastProfile"),
        "in-use": t("settings.profileInUse", { name: profile.name }),
      };
      setDrawerNotice({
        tone: result === "removed" ? "success" : "error",
        text: messages[result],
      });
      if (result === "removed" || result === "stale") await loadProviders();
    } catch {
      setDrawerNotice({ tone: "error", text: t("settings.removeProfileError") });
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleTestProvider(profileName: string) {
    if (!connected || testing) return;
    setTesting(profileName);
    try {
      const res = await client.rpc.providers.test({ profileName });
      const messages = {
        listed: t("settings.modelListed"),
        missing: t("settings.modelMissing"),
        invalid: t("settings.invalidCatalog"),
      };
      const detail = res.catalog ? messages[res.catalog] : res.detail;
      setDrawerNotice({
        tone: res.ok ? "success" : "error",
        text: `${res.ok ? "✓" : "✕"} ${res.profileName} (${res.modelId}): ${detail}`,
      });
    } catch {
      setDrawerNotice({ tone: "error", text: t("settings.testFailed") });
    } finally {
      setTesting(undefined);
    }
  }

  return {
    connected,
    client,
    providers,
    sharing,
    setSharing,
    setSharingDirty,
    testing,
    savingProfile,
    newProfileName,
    setNewProfileName,
    newProviderKind,
    setNewProviderKind,
    newModelId,
    setNewModelId,
    newBaseUrl,
    setNewBaseUrl,
    loadProviders,
    clear,
    keyUsers,
    handleAddProviderProfile,
    handleTestProvider,
    handleRemoveProvider,
    setDrawerNotice,
    dirty: Boolean(
      newProfileName ||
      newModelId ||
      newBaseUrl ||
      newProviderKind !== "openai-compatible" ||
      sharingDirty,
    ),
  };
}
type State = ReturnType<typeof useProviderSettings>;
export function ProviderSettings({
  state,
  onKey,
}: {
  state: State;
  onKey: (keyName: string, profile: string) => void;
}) {
  const t = useTranslations();
  const {
    connected,
    client,
    providers,
    sharing,
    setSharing,
    setSharingDirty,
    testing,
    savingProfile,
    loadProviders,
    keyUsers,
    handleTestProvider,
    handleRemoveProvider,
    setDrawerNotice,
  } = state;
  const [confirming, setConfirming] = useState<string>();
  const removeDisabled = !connected || savingProfile || !!testing || !!sharing;
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">{t("settings.profiles")}</p>
      <div className="space-y-2">
        {providers.map((p) => (
          <div
            key={p.name}
            className="rounded-panel border border-border bg-background/70 px-3.5 py-2.5 text-xs"
          >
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
                    setConfirming(undefined);
                    setSharing(sharing === p.modelRevision ? undefined : p.modelRevision);
                  }}
                >
                  {t("settings.addModel")}
                </Button>
              )}
              {p.secretKeyName && (
                <Button size="sm" variant="ghost" onClick={() => onKey(p.secretKeyName!, p.name)}>
                  {t("settings.setKey")}
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                disabled={!connected || !!testing || savingProfile}
                loading={testing === p.name}
                onClick={() => void handleTestProvider(p.name)}
              >
                {t("settings.test")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive"
                aria-label={t("settings.removeProfile", { name: p.name })}
                aria-expanded={confirming === p.modelRevision}
                disabled={removeDisabled}
                onClick={() => {
                  setDrawerNotice(null);
                  setConfirming(confirming === p.modelRevision ? undefined : p.modelRevision);
                }}
              >
                {t("settings.remove")}
              </Button>
            </div>
            {confirming === p.modelRevision && connected && (
              <div
                role="group"
                aria-label={t("settings.removeProfile", { name: p.name })}
                className="mt-2.5 flex flex-wrap items-center gap-2 rounded-control border border-destructive/30 bg-destructive-soft/45 p-2.5"
              >
                <p className="min-w-0 flex-1 basis-48 break-words text-foreground" role="alert">
                  {t("settings.confirmRemoveProfile", { name: p.name, model: p.modelId })}
                </p>
                <Button variant="secondary" size="sm" onClick={() => setConfirming(undefined)}>
                  {t("common.cancel")}
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={removeDisabled}
                  onClick={() => {
                    setConfirming(undefined);
                    void handleRemoveProvider(p);
                  }}
                >
                  {t("settings.confirmRemove")}
                </Button>
              </div>
            )}
            {sharing === p.modelRevision && connected && (
              <SharedModelForm
                source={p}
                providers={providers}
                rpc={client.rpc}
                onClose={() => setSharing(undefined)}
                onDirtyChange={setSharingDirty}
                onAdded={async () => {
                  setSharing(undefined);
                  setDrawerNotice({ tone: "success", text: t("settings.saved") });
                  await loadProviders();
                }}
              />
            )}
          </div>
        ))}
      </div>

      <details className="border-t border-border pt-4">
        <summary className="cursor-pointer text-sm font-medium">{t("settings.custom")}</summary>
        <NewProviderForm state={state} />
      </details>
    </div>
  );
}
function NewProviderForm({ state }: { state: State }) {
  const t = useTranslations();
  const {
    sharing,
    providers,
    savingProfile,
    newProfileName,
    setNewProfileName,
    newProviderKind,
    setNewProviderKind,
    newModelId,
    setNewModelId,
    newBaseUrl,
    setNewBaseUrl,
    handleAddProviderProfile,
  } = state;
  const canAdd =
    providers.length > 0 &&
    !savingProfile &&
    !sharing &&
    Boolean(newProfileName.trim()) &&
    Boolean(newModelId.trim()) &&
    (newProviderKind !== "openai-compatible" || Boolean(newBaseUrl.trim()));
  return (
    <div
      className="space-y-3 pt-3"
      onKeyDown={(event) => {
        if (
          event.key === "Enter" &&
          !event.nativeEvent.isComposing &&
          event.target instanceof HTMLInputElement &&
          canAdd
        ) {
          event.preventDefault();
          void handleAddProviderProfile();
        }
      }}
    >
      <TextField
        {...modelInputProps}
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
          if (value === "openai" || value === "anthropic" || value === "openai-compatible")
            setNewProviderKind(value);
        }}
        options={[
          { value: "openai", label: "OpenAI" },
          { value: "anthropic", label: "Anthropic" },
          { value: "openai-compatible", label: t("settings.compatible") },
        ]}
      />
      <TextField
        {...modelInputProps}
        type="text"
        disabled={savingProfile}
        value={newModelId}
        onChange={(e) => setNewModelId(e.target.value)}
        label={t("settings.model")}
      />
      <TextField
        {...modelInputProps}
        type="text"
        disabled={savingProfile}
        value={newBaseUrl}
        onChange={(e) => setNewBaseUrl(e.target.value)}
        label={t(newProviderKind === "openai-compatible" ? "settings.requiredUrl" : "settings.url")}
      />
      <Button
        size="sm"
        variant="primary"
        loading={savingProfile}
        disabled={!canAdd}
        onClick={() => void handleAddProviderProfile()}
      >
        {t("settings.add")}
      </Button>
    </div>
  );
}
