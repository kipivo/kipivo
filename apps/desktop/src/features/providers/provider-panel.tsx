import { useState, type Dispatch, type SetStateAction } from "react";
import { Providers, type ModelSpec, type ProviderView } from "../../mygo.gen";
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
}) {
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const providerAvailable = providers.some((p) => p.id === selectedProviderId);
  const effectiveModel = providerAvailable ? modelId.trim() : "";
  const [provName, setProvName] = useState("");
  const [provEndpoint, setProvEndpoint] = useState("https://api.openai.com/v1");
  const [provApiKey, setProvApiKey] = useState("");
  async function handleSaveProvider() {
    setBusy(true);
    setErrorMessage(null);
    try {
      const saved = await Providers.saveProvider({
        displayName: provName,
        endpoint: provEndpoint,
        apiKey: provApiKey,
      });
      const list = await Providers.listProviders();
      setProviders(list);
      setSelectedProviderId(saved.id);
      if (modelId === DEFAULT_MODEL_ID) setModelId("gpt-4o-mini");
      setProvName("");
      setProvApiKey("");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "保存模型配置失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteProvider(id: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      if (!window.confirm("移除该模型服务及其凭据？历史回答会保留。")) return;
      await Providers.deleteProvider(id);
      const list = await Providers.listProviders();
      setProviders(list);
      if (selectedProviderId === id) setResolvedModel(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "删除模型配置失败");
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
      <div className="mt-3 space-y-2 rounded-xl border border-line bg-hover p-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="选择模型服务"
            value={selectedProviderId}
            onChange={(event) => {
              const next = event.target.value;
              setSelectedProviderId(next);
              if (next === DEFAULT_PROVIDER_ID) {
                setModelId(DEFAULT_MODEL_ID);
              } else if (modelId === DEFAULT_MODEL_ID) {
                setModelId("gpt-4o-mini");
              }
            }}
            className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
          >
            {!providerAvailable && (
              <option value={selectedProviderId} disabled>
                服务不可用，请重新选择
              </option>
            )}
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName}
                {!p.builtIn && !p.hasCredential ? "（未设密钥）" : ""}
              </option>
            ))}
          </select>
          {selectedProviderId !== DEFAULT_PROVIDER_ID ? (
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
        {providerAvailable && selectedProviderId !== DEFAULT_PROVIDER_ID && (
          <Catalog
            key={selectedProviderId}
            id={selectedProviderId}
            endpoint={providers.find((p) => p.id === selectedProviderId)?.endpoint || ""}
            select={setModelId}
          />
        )}
        <button
          type="button"
          disabled={!effectiveModel}
          className="text-accent"
          onClick={() => {
            try {
              onDefault();
              setNotice("已保存应用默认模型");
            } catch {
              setNotice("无法保存默认模型");
            }
          }}
        >
          设为应用默认
        </button>{" "}
        {notice}
        {currentModel && selectedProviderId !== DEFAULT_PROVIDER_ID && (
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
        {providers.some((p) => !p.builtIn) ? (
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
        <div className="grid gap-1.5 border-t border-line pt-2">
          <input
            type="text"
            value={provName}
            onChange={(event) => setProvName(event.target.value)}
            placeholder="名称（如 OpenAI / DeepSeek）"
            aria-label="模型服务名称"
            className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
          />
          <input
            type="url"
            value={provEndpoint}
            onChange={(event) => setProvEndpoint(event.target.value)}
            placeholder="HTTPS Endpoint（或本机回环 HTTP）"
            aria-label="模型服务端点"
            className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
          />
          <div className="flex gap-2">
            <input
              type="password"
              value={provApiKey}
              onChange={(event) => setProvApiKey(event.target.value)}
              placeholder="API Key（写入系统钥匙串，不落库）"
              aria-label="API 密钥"
              className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            />
            <button
              type="button"
              disabled={busy || !provName.trim() || !provEndpoint.trim()}
              onClick={() => void handleSaveProvider()}
              className="shrink-0 rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-canvas disabled:opacity-50"
            >
              保存
            </button>
          </div>
        </div>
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
