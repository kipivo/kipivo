import { useState } from "react";
import { formatAppError } from "../../lib/app-error";
import { Providers, type ModelSpec } from "../../mygo.gen";

const control =
  "rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink disabled:opacity-50";

export function ModelSettingsPanel({
  model,
  onSaved,
}: {
  model: ModelSpec;
  onSaved: (model: ModelSpec) => void;
}) {
  const { providerId, modelId, capabilities } = model;
  const [tokenCounter, setCounter] = useState(
    model.counterOverride ? (model.tokenCounter ?? "") : "",
  );
  const [size, setSize] = useState(String(capabilities.contextWindow));
  const [output, setOutput] = useState(String(capabilities.maxOutputTokens));
  const [toolOverride, setTools] = useState<boolean>();
  const tools = toolOverride ?? capabilities.toolCalls;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const valid =
    Number.isInteger(+size) &&
    +size >= 512 &&
    +size <= 100000000 &&
    Number.isInteger(+output) &&
    +output > 0 &&
    +output < +size - 256;
  async function inspect() {
    setBusy(true);
    try {
      const info = await Providers.inspectModel(providerId, modelId);
      if (info.contextWindow != null) setSize(String(info.contextWindow));
      if (info.maxOutputTokens != null) setOutput(String(info.maxOutputTokens));
      if (info.toolCalls != null) setTools(info.toolCalls);
      const missing = [
        info.contextWindow == null && "上下文",
        info.maxOutputTokens == null && "最大输出",
        info.toolCalls == null && "工具调用",
      ].filter(Boolean);
      setNotice(
        missing.length
          ? "服务未声明" + missing.join("、") + "，请核对后保存。"
          : "已读取服务配置，保存后生效。",
      );
    } catch (error) {
      setNotice(formatAppError(error, "无法从模型服务读取参数，请按服务说明手动填写。"));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    try {
      const updated = await Providers.saveModelSettings({
        providerId,
        modelId,
        contextWindow: +size,
        maxOutputTokens: +output,
        toolCalls: tools,
        tokenCounter: tokenCounter || undefined,
      });
      onSaved(updated);
      setNotice("已保存，新对话和后续请求将使用这些设置。");
    } catch {
      setNotice("保存失败，请检查参数或重新选择模型。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="rounded-xl border border-line p-2 text-xs">
      <summary className="cursor-pointer text-secondary">
        模型能力 ·{" "}
        {model.capabilityRevision === "text-fallback"
          ? "默认文本配置，待确认"
          : capabilities.contextWindow +
            " tokens · " +
            (capabilities.toolCalls ? "支持工具" : "仅文本")}
      </summary>
      <fieldset className="mt-2 grid gap-2" disabled={busy}>
        <div className="flex flex-wrap items-center gap-2">
          <label className="grid gap-1">
            上下文窗口
            <input
              type="number"
              min={512}
              max={100000000}
              value={size}
              onChange={(e) => setSize(e.target.value)}
              className={control + " w-28"}
            />
          </label>
          <label className="grid gap-1">
            最大输出
            <input
              type="number"
              min={1}
              value={output}
              onChange={(e) => setOutput(e.target.value)}
              className={control + " w-28"}
            />
          </label>
          <label className="grid gap-1">
            离线 Token 计数
            <select
              value={tokenCounter}
              className={control}
              onChange={(e) => setCounter(e.target.value)}
            >
              <option value="">自动识别</option>
              <option value="o200k_base">o200k_base</option>
              <option value="cl100k_base">cl100k_base</option>
              <option value="estimate">近似估算</option>
            </select>
          </label>
          <label className="inline-flex items-center gap-1">
            <input type="checkbox" checked={tools} onChange={(e) => setTools(e.target.checked)} />
            支持工具调用
          </label>
        </div>
        <p className="text-secondary">
          自动识别失败时使用近似估算。自定义模型别名可按服务说明选择词表。
        </p>
        <p className="text-secondary">仅用于当前服务的 {modelId}。联网授权仍由 Bot 单独管理。</p>
        <p className="text-secondary">
          对话超出窗口时，可能会将较早的消息发给当前模型生成摘要，每轮最多额外调用一次。原文保留在本机。
        </p>
        {!valid && <p role="alert">请填写整数，输出后须保留超过 256 个输入 token。</p>}
        <div className="flex gap-2">
          <button type="button" className={control} onClick={() => void inspect()}>
            从服务读取
          </button>
          <button type="button" className={control} disabled={!valid} onClick={() => void save()}>
            保存模型设置
          </button>
        </div>
        {notice && <output className="text-secondary">{notice}</output>}
      </fieldset>
    </details>
  );
}
