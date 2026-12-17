import { useState } from "react";
import { uiButton, uiField } from "@kipivo/ui";
import { useLatestRead } from "../../lib/useLatestRead";
import { formatAppError } from "../../lib/app-error";
import { Providers, type ProviderView } from "../../mygo.gen";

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
  select,
  onCatalogChange,
}: {
  onCatalogChange: () => void;
  labelPrefix: string;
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
          aria-label={labelPrefix + "服务模型列表"}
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
