import { useState, type Dispatch, type SetStateAction } from "react";
import { SettingsCard, SettingsSection, uiButton } from "@kipivo/ui";
import { Check, Globe } from "@kipivo/ui/icons";
import { formatAppError } from "../../lib/app-error";
import { useLatestRead } from "../../lib/useLatestRead";
import { Providers, type BotView } from "../../mygo.gen";
import { canRequestTool } from "../chat/run-capabilities";
import { ModelPicker } from "../providers/model-picker";
import type { useModels } from "../providers/useModels";
import { WebPermissions } from "./web-permissions";
import { WebSearchSettings } from "./web-search-settings";

type ModelSelection = ReturnType<typeof useModels>;
type Scope = "" | "search" | "web";
const choices = [
  ["", "沿用下方权限"],
  ["search", "本轮允许搜索"],
  ["web", "本轮允许联网"],
] as const;

function ModelCheck({
  model,
  enabled,
  onEnabled,
}: {
  model: ModelSelection;
  enabled: boolean;
  onEnabled: () => void;
}) {
  const { selectedProviderId, effectiveModel } = model;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [verified, setVerified] = useState(false);
  const check = useLatestRead();
  async function enable() {
    if (busy) return;
    const signal = check.start();
    setBusy(true);
    setError("");
    setVerified(false);
    try {
      const result = await Providers.enableModelTools.with({ signal })(
        selectedProviderId,
        effectiveModel,
      );
      if (signal.aborted) return;
      if (
        result.providerId !== selectedProviderId ||
        result.modelId !== effectiveModel ||
        !result.capabilities.toolCalls
      ) {
        setError("模型配置已改变，请重新检测。");
        return;
      }
      model.onCatalogChange();
      setVerified(true);
      onEnabled();
    } catch (err) {
      if (!signal.aborted)
        setError(formatAppError(err, "检测未通过，请检查网络或切换到支持工具调用的模型。"));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 basis-60 text-[11px] leading-relaxed text-secondary">
          {busy ? (
            <output>正在验证模型能否调用工具并读取结果…</output>
          ) : verified && enabled ? (
            <output>已验证并开启工具调用，原有权限不变。</output>
          ) : (
            <>
              检测会发送两次简短的模型请求，可能产生少量费用。仅使用测试内容，
              {enabled ? "不包含聊天记录。" : "通过后只开启当前模型，原有权限不变。"}
            </>
          )}
        </p>
        {busy ? (
          <button
            type="button"
            className={uiButton.secondary}
            onClick={() => {
              check.cancel();
              setBusy(false);
            }}
          >
            取消检测
          </button>
        ) : !verified || !enabled ? (
          <button
            type="button"
            className={enabled ? uiButton.secondary : uiButton.primary}
            onClick={() => void enable()}
          >
            {enabled ? "检测模型" : "检测并开启"}
          </button>
        ) : null}
      </div>
      {error && (
        <p role="alert" className="text-accent">
          {error}
        </p>
      )}
    </div>
  );
}

function ModelAccess({ model, configure }: { model: ModelSelection; configure: () => void }) {
  const [switching, setSwitching] = useState(false);
  const { providers, selectedProviderId, effectiveModel, runCapabilities } = model;
  const available = providers.filter((p) => !p.builtIn && p.hasCredential);
  const service = available.find((p) => p.id === selectedProviderId);
  const selected = !!service && !!effectiveModel;
  const enabled = selected && canRequestTool(runCapabilities?.tools.webSearch);
  const picker = switching || !selected;
  return (
    <SettingsCard>
      <div className="space-y-2 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1 basis-44">
            <div className="flex items-center gap-1.5 font-medium">
              {enabled ? <Check size={15} className="text-accent" /> : <Globe size={15} />}
              <output>
                {enabled
                  ? "模型联网已开启"
                  : selected
                    ? "当前模型尚未开启联网"
                    : "请选择可联网的模型"}
              </output>
            </div>
            {selected && (
              <p className="mt-1 break-all text-secondary">
                {service.displayName} · {effectiveModel}
              </p>
            )}
          </div>
          {available.length > 0 && selected && (
            <button
              type="button"
              className={uiButton.secondary}
              aria-expanded={picker}
              onClick={() => setSwitching(!switching)}
            >
              {picker ? "收起模型列表" : "切换模型"}
            </button>
          )}
          {!available.length && (
            <button type="button" className={uiButton.primary} onClick={configure}>
              配置模型服务
            </button>
          )}
        </div>
        {enabled && (
          <p className="text-secondary">直接问天气、汇率等实时问题，模型可按下方权限搜索。</p>
        )}
        {selected ? (
          <ModelCheck
            key={JSON.stringify([selectedProviderId, effectiveModel])}
            model={model}
            enabled={enabled}
            onEnabled={() => setSwitching(false)}
          />
        ) : (
          <p className="text-secondary">离线演示无法查询实时信息。请选择已配置的模型服务。</p>
        )}
      </div>
      {picker && available.length > 0 && (
        <div className="min-w-0 space-y-3 px-4 py-3">
          <ModelPicker
            {...model}
            configuredOnly
            hideModel={!service}
            onSwitch={() => setSwitching(true)}
          />
        </div>
      )}
    </SettingsCard>
  );
}

export function WebAccessPanel({
  model,
  bot,
  setBots,
  configure,
  scope,
  setScope,
}: {
  model: ModelSelection;
  bot?: BotView;
  setBots: Dispatch<SetStateAction<BotView[]>>;
  configure: () => void;
  scope: Scope;
  setScope?: (scope: Scope) => void;
}) {
  return (
    <div className="space-y-5 text-xs text-ink">
      <ModelAccess model={model} configure={configure} />
      <WebSearchSettings />
      {setScope && canRequestTool(model.runCapabilities?.tools.webSearch) && (
        <SettingsSection title="仅下一条消息">
          <div className="flex flex-wrap gap-1 rounded-lg border border-line bg-canvas p-1">
            {choices.map(([value, label]) => (
              <button
                key={value}
                type="button"
                disabled={value === "web" && !canRequestTool(model.runCapabilities?.tools.webFetch)}
                aria-pressed={scope === value}
                className="flex-1 rounded-md px-2 py-1.5 whitespace-nowrap text-secondary hover:bg-hover aria-pressed:bg-surface aria-pressed:font-medium aria-pressed:text-ink aria-pressed:shadow-sm"
                onClick={() => setScope(value)}
              >
                {label}
              </button>
            ))}
          </div>
          {scope && (
            <p className="text-[11px] text-secondary">
              {scope === "web"
                ? "本轮允许搜索及读取公开网页。"
                : "本轮允许发送搜索词，读取网页仍按下方权限执行。"}
              发送后自动恢复。
            </p>
          )}
        </SettingsSection>
      )}
      {bot && <WebPermissions key={bot.id} bot={bot} setBots={setBots} />}
    </div>
  );
}
