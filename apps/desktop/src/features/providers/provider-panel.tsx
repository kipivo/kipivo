import { SettingsCard, SettingsSection, uiButton, uiField } from "@kipivo/ui";
import { toast } from "@kipivo/ui/toast";
import { useState, type Dispatch, type SetStateAction } from "react";
import { useLatestRead } from "../../lib/useLatestRead";
import { formatAppError } from "../../lib/app-error";
import { devCredentialHint, sqliteDev } from "../../lib/dev-storage";
import {
  Providers,
  type SaveProviderInput,
  type ModelSpec,
  type ProviderView,
} from "../../mygo.gen";
import { AddProviderForm } from "./add-provider-form";
import { ModelSettingsPanel } from "../chat/model-settings-panel";
const DEFAULT_PROVIDER_ID = "fixture";
const DEFAULT_MODEL_ID = "fixture-text";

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
  onCatalogChange,
  onStart,
  showCapabilities,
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
  onCatalogChange: () => void;
  onStart?: () => void;
  showCapabilities?: boolean;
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
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="选择模型服务"
                  value={selectedProviderId}
                  onChange={(event) => {
                    const next = event.target.value;
                    setSelectedProviderId(next);
                    if (next === DEFAULT_PROVIDER_ID) {
                      setModelId(DEFAULT_MODEL_ID);
                    } else {
                      setAdding(false);
                      setModelId("");
                    }
                  }}
                  className={uiField + " min-w-0 flex-1"}
                >
                  {!providerAvailable && (
                    <option value={selectedProviderId} disabled>
                      服务不可用，请重新选择
                    </option>
                  )}
                  {onStart && (
                    <option value="fixture" disabled>
                      选择已保存的服务
                    </option>
                  )}
                  {providers
                    .filter((p) => !onStart || (!p.builtIn && p.hasCredential))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.displayName}
                        {p.credentialUnavailable
                          ? "（密钥暂不可用）"
                          : !p.builtIn && !p.hasCredential
                            ? "（未设密钥）"
                            : ""}
                      </option>
                    ))}
                </select>
                {!configuring && selectedProviderId !== DEFAULT_PROVIDER_ID ? (
                  <input
                    type="text"
                    value={modelId}
                    onChange={(event) => setModelId(event.target.value)}
                    placeholder="模型名，如 gpt-4o-mini"
                    aria-label="模型名称"
                    className={uiField + " w-44"}
                  />
                ) : null}
              </div>

              {!configuring && chosen && (
                <Catalog
                  key={selectedProviderId}
                  id={selectedProviderId}
                  endpoint={chosen.endpoint}
                  select={setModelId}
                  onCatalogChange={onCatalogChange}
                />
              )}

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
function Catalog({
  id,
  endpoint,
  select,
  onCatalogChange,
}: {
  onCatalogChange: () => void;
  id: string;
  endpoint: string;
  select: (value: string) => void;
}) {
  const [ids, setIds] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [status, setStatus] = useState("");
  const read = useLatestRead();
  async function test() {
    const signal = read.start();
    setBusy(true);
    setIds([]);
    try {
      const models = await Providers.listModels.with({ signal })(id);
      if (signal.aborted) return;
      setIds(models);
      onCatalogChange();
      setStatus(
        models.length
          ? "连接正常 · " + models.length + " 个模型"
          : "连接正常，服务未列出模型，请手动填写。",
      );
    } catch (e) {
      if (signal.aborted) return;
      const detail = String(e);
      setStatus(
        formatAppError(
          e,
          /UNSUPPORTED|discovery_unsupported/.test(detail)
            ? "服务不支持模型列表，请手动填写"
            : "未能连接服务，请检查地址或网络。",
        ),
      );
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <div className="space-y-2 rounded-lg border border-line bg-canvas px-3 py-2.5">
      <p className="text-[11px] break-all text-secondary">
        将使用已保存的密钥读取 {endpoint}/models。服务明确支持工具调用时自动启用，手动设置优先。
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          className={uiButton.secondary}
          onClick={() => void test()}
        >
          {busy ? "连接中…" : "测试连接并获取模型"}
        </button>
        {status && <output className="text-[11px] text-secondary">{status}</output>}
      </div>
      {ids.length > 0 && (
        <select
          aria-label="服务模型列表"
          className={uiField}
          value=""
          onChange={(e) => select(e.target.value)}
        >
          <option value="" disabled>
            从列表选择
          </option>
          {ids.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      )}
    </div>
  );
}
