import { useEffect, useMemo, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { uiButton, uiField } from "@kipivo/ui";
import { useLatestRead } from "../../lib/useLatestRead";
import { formatAppError } from "../../lib/app-error";
import { Providers, type ModelCatalogView, type ProviderView } from "../../mygo.gen";

const DEFAULT_PROVIDER_ID = "fixture";
const DEFAULT_MODEL_ID = "fixture-text";

export function ModelPicker({
  providers,
  selectedProviderId,
  setSelectedProviderId,
  modelId,
  setModelId,
  onCatalogChange,
  labelPrefix = "",
  configuredOnly,
  hideModel,
  onSwitch,
}: {
  providers: ProviderView[];
  selectedProviderId: string;
  setSelectedProviderId: (id: string) => void;
  modelId: string;
  setModelId: (id: string) => void;
  onCatalogChange: () => void;
  labelPrefix?: string;
  configuredOnly?: boolean;
  hideModel?: boolean;
  onSwitch?: () => void;
}) {
  const chosen = providers.find(
    (p) => p.id === selectedProviderId && !p.builtIn && p.hasCredential,
  );
  const providerAvailable = configuredOnly
    ? !!chosen
    : providers.some((p) => p.id === selectedProviderId);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={labelPrefix + "选择模型服务"}
          value={selectedProviderId}
          onChange={(event) => {
            const next = event.target.value;
            setSelectedProviderId(next);
            if (next === DEFAULT_PROVIDER_ID) {
              setModelId(DEFAULT_MODEL_ID);
            } else {
              onSwitch?.();
              setModelId("");
            }
          }}
          className={uiField + " min-w-0 flex-1 basis-36"}
        >
          {!providerAvailable && selectedProviderId !== DEFAULT_PROVIDER_ID && (
            <option value={selectedProviderId} disabled>
              服务不可用，请重新选择
            </option>
          )}
          {configuredOnly && (
            <option value="fixture" disabled>
              选择已保存的服务
            </option>
          )}
          {providers
            .filter((p) => !configuredOnly || (!p.builtIn && p.hasCredential))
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
        {!hideModel && selectedProviderId !== DEFAULT_PROVIDER_ID ? (
          <input
            type="text"
            value={modelId}
            onChange={(event) => setModelId(event.target.value)}
            placeholder="模型名，如 gpt-4o-mini"
            aria-label={labelPrefix + "模型名称"}
            className={uiField + " min-w-0 flex-1 basis-40"}
          />
        ) : null}
      </div>

      {!hideModel && chosen && (
        <Catalog
          key={selectedProviderId}
          labelPrefix={labelPrefix}
          id={selectedProviderId}
          endpoint={chosen.endpoint}
          selected={modelId}
          select={setModelId}
          onCatalogChange={onCatalogChange}
        />
      )}
    </>
  );
}

function Catalog({
  labelPrefix,
  id,
  endpoint,
  selected,
  select,
  onCatalogChange,
}: {
  onCatalogChange: () => void;
  labelPrefix: string;
  id: string;
  endpoint: string;
  selected: string;
  select: (value: string) => void;
}) {
  const [catalog, setCatalog] = useState<ModelCatalogView[]>([]),
    [busy, setBusy] = useState(false),
    [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((m) => !q || (m.displayName + " " + m.modelId).toLowerCase().includes(q));
  }, [catalog, query]);
  useEffect(() => {
    if (!isMyGo()) return;
    let active = true;
    void Providers.listModelCatalog(id)
      .then((items) => {
        if (active) setCatalog(items);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [id]);
  const read = useLatestRead();
  async function test() {
    const signal = read.start();
    setBusy(true);
    try {
      await Providers.listModels.with({ signal })(id);
      if (signal.aborted) return;
      const items = await Providers.listModelCatalog.with({ signal })(id);
      if (signal.aborted) return;
      setCatalog(items);
      onCatalogChange();
      setStatus(
        items.length
          ? "已同步 · " + items.length + " 个模型"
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
      {catalog.length > 0 && (
        <div className="grid gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索模型"
            aria-label={labelPrefix + "搜索模型"}
            className={uiField}
          />
          <select
            aria-label={labelPrefix + "服务模型列表"}
            className={uiField}
            value={selected}
            onChange={(e) => select(e.target.value)}
          >
            {!selected && <option value="">选择模型</option>}
            {filtered.map((m) => (
              <option key={m.modelId} value={m.modelId}>
                {m.displayName} · {m.contextWindow.toLocaleString()} tokens
                {m.toolCalls ? " · 工具" : ""}
              </option>
            ))}
          </select>
          {selected &&
            catalog.find((m) => m.modelId === selected) &&
            (() => {
              const m = catalog.find((item) => item.modelId === selected)!;
              return (
                <p className="text-[11px] text-secondary">
                  {m.source === "remote" ? "已缓存服务目录" : "内置模型预设"} ·{" "}
                  {m.contextWindow.toLocaleString()} 上下文
                  {m.toolCalls ? " · 支持工具" : " · 仅文本"}
                </p>
              );
            })()}
        </div>
      )}
    </div>
  );
}
