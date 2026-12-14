import { useCallback, useState } from "react";
import { useTranslations } from "@kipivo/i18n/desktop";
import { invoke } from "@tauri-apps/api/core";
import { Button, SecretField, TextField } from "@kipivo/ui/web";
import type { DrawerNotice } from "./settings-dialog";
const defaultKeyName = "provider.openai.api_key";
export function useSecretSettings({
  userId,
  isTauri,
  setDrawerNotice,
  keyUsers,
  loadProviders,
}: {
  userId: string;
  isTauri: boolean;
  setDrawerNotice: (notice: DrawerNotice) => void;
  keyUsers: (name: string) => string[];
  loadProviders: () => Promise<void>;
}) {
  const t = useTranslations();
  const [secretKeys, setSecretKeys] = useState<string[]>([]);
  const [secretName, setSecretName] = useState(defaultKeyName);
  const [secretValue, setSecretValue] = useState("");
  const [savingSecret, setSavingSecret] = useState(false);
  const loadSecrets = useCallback(async () => {
    if (!isTauri) return;
    try {
      const keys = await invoke<string[]>("kipivo_secret_list", { userId });
      setSecretKeys(keys);
    } catch {
      setSecretKeys([]);
    }
  }, [isTauri, userId]);
  async function handleSaveSecret() {
    if (!secretName.trim() || !secretValue.trim()) return;
    if (!isTauri) {
      setDrawerNotice({ tone: "error", text: t("settings.native") });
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
      setDrawerNotice({ tone: "success", text: t("settings.stored", { name: secretName.trim() }) });
    } catch {
      setDrawerNotice({ tone: "error", text: t("settings.saveError") });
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
      setDrawerNotice({ tone: "success", text: t("settings.deleted", { name: key }) });
    } catch {
      setDrawerNotice({ tone: "error", text: t("settings.deleteError") });
    }
  }

  function clear() {
    setSecretName(defaultKeyName);
    setSecretValue("");
  }
  return {
    secretKeys,
    secretName,
    setSecretName,
    secretValue,
    setSecretValue,
    savingSecret,
    keyUsers,
    loadSecrets,
    clear,
    handleSaveSecret,
    handleDeleteSecret,
    dirty: Boolean(secretValue),
  };
}
export function SecretSettings({ state }: { state: ReturnType<typeof useSecretSettings> }) {
  const t = useTranslations();
  const {
    secretKeys,
    secretName,
    setSecretName,
    secretValue,
    setSecretValue,
    savingSecret,
    keyUsers,
    handleSaveSecret,
    handleDeleteSecret,
  } = state;
  const affected = keyUsers(secretName.trim());
  return (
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
          placeholder={defaultKeyName}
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
              className="flex items-center justify-between rounded-control border border-border bg-background/70 px-3 py-2 text-xs"
            >
              <div className="min-w-0 break-all">
                <code className="font-mono">{key}</code>
                <p className="text-muted-foreground">{keyUsers(key).join(" · ")}</p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => void handleDeleteSecret(key)}>
                {t("settings.remove")}
              </Button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
