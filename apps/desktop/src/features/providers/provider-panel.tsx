import { SettingsCard, SettingsSection, uiButton, uiField } from "@kipivo/ui";
import { toast } from "@kipivo/ui/toast";
import { useState, type Dispatch, type SetStateAction } from "react";
import { IntentModelSettings } from "./intent-model-settings";
import { ModelPicker } from "./model-picker";
import { formatAppError } from "../../lib/app-error";
import { devCredentialHint, sqliteDev } from "../../lib/dev-storage";
import {
  Providers,
  type SaveProviderInput,
  type IntentModel,
  type ModelSpec,
  type ProviderView,
} from "../../mygo.gen";
import { AddProviderForm } from "./add-provider-form";
import { ModelSettingsPanel } from "../chat/model-settings-panel";
const DEFAULT_PROVIDER_ID = "fixture";

export function ProviderPanel({
  providers,
  setProviders,
  selectedProviderId,
  setSelectedProviderId,
  modelId,
  setModelId,
  currentModel,
  setResolvedModel,
  onDefault,
  router,
  saveRouter,
  onCatalogChange,
  onStart,
  showCapabilities,
  openWeb,
}: {
  providers: ProviderView[];
  setProviders: Dispatch<SetStateAction<ProviderView[]>>;
  selectedProviderId: string;
  setSelectedProviderId: (id: string) => void;
  modelId: string;
  setModelId: (id: string) => void;
  currentModel: ModelSpec | null;
  setResolvedModel: Dispatch<SetStateAction<ModelSpec | null>>;
  onDefault: () => void;
  router?: IntentModel;
  saveRouter: (model?: IntentModel) => void;
  onCatalogChange: () => void;
  onStart?: () => void;
  showCapabilities?: boolean;
  openWeb?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const providerAvailable = providers.some((p) => p.id === selectedProviderId);
  const effectiveModel = providerAvailable ? modelId.trim() : "";
  const chosen = providers.find(
    (p) => p.id === selectedProviderId && !p.builtIn && p.hasCredential,
  );
  const [adding, setAdding] = useState(false);
  const configuring = !!onStart && (!chosen || adding);
  async function handleSaveProvider(input: SaveProviderInput) {
    setBusy(true);
    setErrorMessage(null);
    try {
      const saved = await Providers.saveProvider(input);
      setProviders((prev) => [...prev.filter((p) => p.id !== saved.id), saved]);
      if (!input.id) {
        setSelectedProviderId(saved.id);
        setModelId("");
        setAdding(false);
      }
      if (!saved.hasCredential)
        setErrorMessage(sqliteDev ? devCredentialHint : "服务已保存，请先检查系统钥匙串权限。");
      else toast.success("模型服务已保存", { id: "provider" });
      return true;
    } catch (error) {
      setErrorMessage(
        formatAppError(
          error,
          sqliteDev
            ? "保存失败，请检查服务地址和开发目录权限。"
            : "保存失败，请检查服务地址和系统钥匙串权限。",
        ),
      );
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function refreshCredentials() {
    setBusy(true);
    setErrorMessage(null);
    try {
      setProviders(await Providers.listProviders());
    } catch (error) {
      setErrorMessage(formatAppError(error, "无法重新读取模型服务，请稍后重试。"));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteProvider(id: string) {
    if (!window.confirm("移除该模型服务及其凭据？历史回答会保留。")) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await Providers.deleteProvider(id);
      setProviders((prev) => prev.filter((provider) => provider.id !== id));
      if (selectedProviderId === id) setResolvedModel(null);
      toast.success("模型服务已移除", { id: "provider" });
    } catch (error) {
      setErrorMessage(formatAppError(error, "删除模型配置失败"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5 text-xs">
      {errorMessage && (
        <p role="alert" className="rounded-xl bg-hover px-3.5 py-2.5 text-xs text-accent">
          {errorMessage}
        </p>
      )}
      {onStart && (
        <div>
          <p className="text-xs font-medium text-secondary">
            {configuring ? "1 / 2　添加模型服务" : "2 / 2　选择默认模型"}
          </p>
          <p className="mt-1.5 text-sm text-ink">
            {configuring
              ? sqliteDev
                ? "连接兼容 OpenAI 的服务。"
                : "连接兼容 OpenAI 的服务。密钥保存在本机系统钥匙串中。"
              : "测试连接后从列表选择，或手动输入模型名称。开始对话后，由你发送第一条消息。"}
          </p>
        </div>
      )}
      {sqliteDev && (
        <p className="rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-[11px] text-secondary">
          开发模式将 SQLite 凭据库和解密密钥保存在同一目录，请仅使用测试 API Key。
        </p>
      )}
      {providers.some((p) => p.credentialUnavailable) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/25 bg-accent/5 px-3.5 py-2.5">
          <output className="text-accent">
            {sqliteDev ? devCredentialHint : "部分密钥暂时无法读取，请检查系统密钥服务是否已解锁。"}
          </output>
          <button
            type="button"
            className={uiButton.secondary}
            disabled={busy}
            onClick={() => void refreshCredentials()}
          >
            重新检查密钥
          </button>
        </div>
      )}

      {(!onStart || providers.some((p) => !p.builtIn && p.hasCredential)) && (
        <SettingsSection title="当前模型服务">
          <SettingsCard>
            <div className="space-y-3 px-4 py-3">
              <ModelPicker
                providers={providers}
                selectedProviderId={selectedProviderId}
                setSelectedProviderId={setSelectedProviderId}
                modelId={modelId}
                setModelId={setModelId}
                onCatalogChange={onCatalogChange}
                configuredOnly={!!onStart}
                hideModel={configuring}
                onSwitch={() => setAdding(false)}
              />

              {!configuring && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={
                      !effectiveModel ||
                      !providers.some(
                        (p) => p.id === selectedProviderId && (p.builtIn || p.hasCredential),
                      )
                    }
                    className={onStart ? uiButton.primary : uiButton.secondary}
                    onClick={() => {
                      try {
                        onDefault();
                        if (onStart) onStart();
                        toast.success("已保存应用默认模型", { id: "provider" });
                      } catch {
                        toast.error("无法保存默认模型", { id: "provider" });
                      }
                    }}
                  >
                    {onStart ? "设为默认并开始对话" : "设为应用默认"}
                  </button>
                  {onStart && (
                    <button
                      type="button"
                      className={uiButton.secondary}
                      onClick={() => setAdding(true)}
                    >
                      添加其他服务
                    </button>
                  )}
                </div>
              )}

              {!onStart && currentModel && selectedProviderId !== DEFAULT_PROVIDER_ID && (
                <div className="border-t border-line pt-3">
                  <ModelSettingsPanel
                    key={JSON.stringify([selectedProviderId, effectiveModel])}
                    model={currentModel}
                    defaultExpanded={showCapabilities}
                    openWeb={openWeb}
                    onSaved={(updated) =>
                      setResolvedModel((prev) =>
                        prev?.providerId === updated.providerId && prev.modelId === updated.modelId
                          ? updated
                          : prev,
                      )
                    }
                  />
                </div>
              )}
            </div>
          </SettingsCard>
        </SettingsSection>
      )}

      {!onStart && (router || providers.some((p) => !p.builtIn && p.hasCredential)) && (
        <IntentModelSettings
          providers={providers}
          router={router}
          save={saveRouter}
          onCatalogChange={onCatalogChange}
        />
      )}

      {!onStart && providers.some((p) => !p.builtIn) ? (
        <SettingsSection title="已保存的模型服务">
          <SettingsCard>
            <ul className="divide-y divide-line">
              {providers
                .filter((p) => !p.builtIn)
                .map((p) => (
                  <li key={p.id} className="space-y-2 px-4 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-ink">{p.displayName}</p>
                        <p className="truncate text-[11px] text-secondary">{p.endpoint}</p>
                      </div>
                      <button
                        type="button"
                        disabled={busy || p.credentialUnavailable}
                        onClick={() => void handleDeleteProvider(p.id)}
                        className={uiButton.danger + " shrink-0"}
                      >
                        移除
                      </button>
                    </div>
                    {!p.hasCredential && !p.credentialUnavailable && (
                      <form
                        className="flex w-full items-center gap-2"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const form = event.currentTarget;
                          const apiKey = String(new FormData(form).get("key") ?? "").trim();
                          if (!apiKey || busy) return;
                          form.reset();
                          void handleSaveProvider({
                            id: p.id,
                            displayName: p.displayName,
                            endpoint: p.endpoint,
                            apiKey,
                          });
                        }}
                      >
                        <input
                          type="password"
                          name="key"
                          required
                          autoComplete="off"
                          disabled={busy}
                          aria-label={p.displayName + " 的新密钥"}
                          placeholder="重新输入 API Key"
                          className={uiField + " min-w-0 flex-1"}
                        />
                        <button type="submit" disabled={busy} className={uiButton.secondary}>
                          更新密钥
                        </button>
                      </form>
                    )}
                  </li>
                ))}
            </ul>
          </SettingsCard>
        </SettingsSection>
      ) : null}

      {(!onStart || configuring) && (
        <SettingsSection title="添加模型服务">
          <SettingsCard>
            <div className="px-4 py-3">
              <AddProviderForm guided={!!onStart} busy={busy} save={handleSaveProvider} />
            </div>
          </SettingsCard>
        </SettingsSection>
      )}
    </div>
  );
}
