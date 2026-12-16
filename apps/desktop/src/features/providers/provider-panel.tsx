import { toast } from "@kipivo/ui/toast";
import { useState, type Dispatch, type SetStateAction } from "react";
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
      const list = await Providers.listProviders();
      setProviders(list);
      if (selectedProviderId === id) setResolvedModel(null);
      toast.success("模型服务已移除", { id: "provider" });
    } catch (error) {
      setErrorMessage(formatAppError(error, "删除模型配置失败"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {errorMessage && (
        <p role="alert" className="text-xs text-accent">
          {errorMessage}
        </p>
      )}
      {onStart && (
        <div className="mb-4">
          <p className="text-xs text-secondary">
            {configuring ? "1 / 2　添加模型服务" : "2 / 2　选择默认模型"}
          </p>
          <p className="mt-2 text-sm">
            {configuring
              ? sqliteDev
                ? "连接兼容 OpenAI 的服务。"
                : "连接兼容 OpenAI 的服务。密钥保存在本机系统钥匙串中。"
              : "测试连接后从列表选择，或手动输入模型名称。开始对话后，由你发送第一条消息。"}
          </p>
        </div>
      )}
      <div className="mt-3 space-y-3 rounded-xl border border-line bg-hover p-3 text-xs">
        {sqliteDev && (
          <p>开发模式将 SQLite 凭据库和解密密钥保存在同一目录，请仅使用测试 API Key。</p>
        )}
        {providers.some((p) => p.credentialUnavailable) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <output>
              {sqliteDev
                ? devCredentialHint
                : "部分密钥暂时无法读取，请检查系统密钥服务是否已解锁。"}
            </output>
            <button
              type="button"
              className="text-accent"
              disabled={busy}
              onClick={() => void refreshCredentials()}
            >
              重新检查密钥
            </button>
          </div>
        )}
        {(!onStart || providers.some((p) => !p.builtIn && p.hasCredential)) && (
          <>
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
                className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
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
                  className="w-36 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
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
              <button
                type="button"
                disabled={
                  !effectiveModel ||
                  !providers.some(
                    (p) => p.id === selectedProviderId && (p.builtIn || p.hasCredential),
                  )
                }
                className="text-accent"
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
            )}
            {onStart && !configuring && (
              <button className="ml-3 text-secondary" onClick={() => setAdding(true)}>
                添加其他服务
              </button>
            )}
            {!onStart && currentModel && selectedProviderId !== DEFAULT_PROVIDER_ID && (
              <ModelSettingsPanel
                key={JSON.stringify([selectedProviderId, effectiveModel])}
                model={currentModel}
                onSaved={(updated) =>
                  setResolvedModel((prev) =>
                    prev?.providerId === updated.providerId && prev.modelId === updated.modelId
                      ? updated
                      : prev,
                  )
                }
              />
            )}
            {!onStart && providers.some((p) => !p.builtIn) ? (
              <ul className="space-y-1">
                {providers
                  .filter((p) => !p.builtIn)
                  .map((p) => (
                    <li
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="truncate text-secondary">
                        {p.displayName} · {p.endpoint}
                      </span>
                      <button
                        type="button"
                        disabled={busy || p.credentialUnavailable}
                        onClick={() => void handleDeleteProvider(p.id)}
                        className="shrink-0 text-secondary hover:text-ink"
                      >
                        移除
                      </button>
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
                            className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs"
                          />
                          <button type="submit" disabled={busy} className="text-accent">
                            更新密钥
                          </button>
                        </form>
                      )}
                    </li>
                  ))}
              </ul>
            ) : null}
          </>
        )}
        {(!onStart || configuring) && (
          <AddProviderForm guided={!!onStart} busy={busy} save={handleSaveProvider} />
        )}
      </div>
    </>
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
  async function test() {
    setBusy(true);
    setIds([]);
    try {
      const models = await Providers.listModels(id);
      setIds(models);
      onCatalogChange();
      setStatus(
        models.length
          ? "连接正常 · " + models.length + " 个模型"
          : "连接正常，服务未列出模型，请手动填写。",
      );
    } catch (e) {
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
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <p className="break-all text-secondary">
        将使用已保存的密钥读取 {endpoint}/models。服务明确支持工具调用时自动启用，手动设置优先。
      </p>
      <button disabled={busy} className="text-accent" onClick={() => void test()}>
        {busy ? "连接中…" : "测试连接并获取模型"}
      </button>{" "}
      <output>{status}</output>
      {ids.length > 0 && (
        <select
          aria-label="服务模型列表"
          className="w-full rounded border border-line bg-canvas p-2"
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
