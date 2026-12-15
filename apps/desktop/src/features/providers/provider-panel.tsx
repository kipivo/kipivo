import { toast } from "@kipivo/ui/toast";
import { useState, type Dispatch, type SetStateAction } from "react";
import { formatAppError } from "../../lib/app-error";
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
      setSelectedProviderId(saved.id);
      setModelId("");
      setAdding(false);
      if (!saved.hasCredential) setErrorMessage("服务已保存，请先检查系统钥匙串权限。");
      else toast.success("模型服务已保存", { id: "provider" });
      return true;
    } catch {
      setErrorMessage("保存失败，请检查服务地址和系统钥匙串权限。");
      return false;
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
              ? "连接兼容 OpenAI 的服务。密钥保存在本机系统钥匙串中。"
              : "测试连接后从列表选择，或手动输入模型名称。开始对话后，由你发送第一条消息。"}
          </p>
        </div>
      )}
      <div className="mt-3 space-y-3 rounded-xl border border-line bg-hover p-3 text-xs">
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
                      {!p.builtIn && !p.hasCredential ? "（未设密钥）" : ""}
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
            {!configuring && providerAvailable && selectedProviderId !== DEFAULT_PROVIDER_ID && (
              <Catalog
                key={selectedProviderId}
                id={selectedProviderId}
                endpoint={providers.find((p) => p.id === selectedProviderId)?.endpoint || ""}
                select={setModelId}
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
                    <li key={p.id} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate text-secondary">
                        {p.displayName} · {p.endpoint}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteProvider(p.id)}
                        className="shrink-0 text-secondary hover:text-ink"
                      >
                        移除
                      </button>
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
}: {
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
      setStatus(
        models.length
          ? "连接正常 · " + models.length + " 个模型"
          : "连接正常，服务未列出模型，请手动填写。",
      );
    } catch (e) {
      const detail = String(e);
      setStatus(
        /INVALID_CREDENTIALS|authentication_failed/.test(detail)
          ? "认证失败，请检查密钥"
          : /UNSUPPORTED|discovery_unsupported/.test(detail)
            ? "服务不支持模型列表，请手动填写"
            : "未能连接服务，请检查地址或网络。",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <p className="break-all text-secondary">
        将使用已保存的密钥读取 {endpoint}/models，不生成回答。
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
