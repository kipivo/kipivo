import { useState } from "react";
import { uiButton, uiField } from "@kipivo/ui";
import { ChevronDown } from "@kipivo/ui/icons";
import { useLatestRead } from "../../lib/useLatestRead";
import { formatAppError } from "../../lib/app-error";
import { Providers, type ModelSpec } from "../../mygo.gen";

export function ModelSettingsPanel({
  model,
  onSaved,
  defaultExpanded = false,
  openWeb,
}: {
  model: ModelSpec;
  onSaved: (model: ModelSpec) => void;
  defaultExpanded?: boolean;
  openWeb?: () => void;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const { providerId, modelId, capabilities } = model;
  const [tokenCounter, setCounter] = useState(
    model.counterOverride ? (model.tokenCounter ?? "") : "",
  );
  const [size, setSize] = useState(String(capabilities.contextWindow));
  const [output, setOutput] = useState(
    capabilities.maxOutputTokens ? String(capabilities.maxOutputTokens) : "",
  );
  const [toolOverride, setTools] = useState<boolean>();
  const tools = toolOverride ?? capabilities.toolCalls;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const valid =
    Number.isInteger(+size) &&
    +size >= 512 &&
    +size <= 100000000 &&
    (output === "" || (/^\d+$/.test(output) && +output > 0 && +output < +size - 256));
  const read = useLatestRead();
  async function inspect() {
    const signal = read.start();
    setBusy(true);
    try {
      const info = await Providers.inspectModel.with({ signal })(providerId, modelId);
      if (signal.aborted) return;
      if (info.contextWindow != null) setSize(String(info.contextWindow));
      // The catalog advertises a ceiling, not a choice to enforce it.
      if (info.toolCalls != null) setTools(info.toolCalls);
      const missing = [
        info.contextWindow == null && "上下文",
        info.toolCalls == null && "工具调用",
      ].filter(Boolean);
      const status = missing.length
        ? "服务未声明" + missing.join("、") + "，请核对后保存。"
        : "已读取服务配置，保存后生效。";
      setNotice(
        info.maxOutputTokens
          ? status + "服务声明最大输出 " + info.maxOutputTokens + " Token。"
          : status,
      );
    } catch (error) {
      if (signal.aborted) return;
      setNotice(formatAppError(error, "无法从模型服务读取参数，请按服务说明手动填写。"));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    try {
      const updated = await Providers.saveModelSettings({
        providerId,
        modelId,
        contextWindow: +size,
        maxOutputTokens: output === "" ? 0 : Number(output),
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
    <div className="text-xs">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-secondary hover:bg-hover hover:text-ink"
      >
        <ChevronDown size={14} className={expanded ? "" : "-rotate-90"} />
        模型能力 ·{" "}
        {model.capabilityRevision === "text-fallback"
          ? "默认文本配置，待确认"
          : capabilities.contextWindow +
            " tokens · " +
            (capabilities.toolCalls ? "支持工具" : "仅文本")}
      </button>
      {expanded && (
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
                className={uiField + " w-28"}
              />
            </label>
            <label className="grid gap-1">
              最大输出
              <input
                type="text"
                inputMode="numeric"
                placeholder="自动"
                spellCheck={false}
                autoCorrect="off"
                value={output}
                onChange={(e) => {
                  setOutput(e.target.value);
                  setNotice("");
                }}
                className={uiField + " w-28"}
              />
            </label>
            <label className="grid gap-1">
              离线 Token 计数
              <select
                value={tokenCounter}
                className={uiField}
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
            最大输出留空时由模型服务决定，任务总预算仍然有效。推理也可能占用输出额度并产生费用。
            {output !== "" && (
              <button
                type="button"
                className="ml-1 rounded-md px-1.5 py-1 font-medium text-ink hover:bg-hover"
                onClick={() => {
                  setOutput("");
                  setNotice("");
                }}
              >
                恢复自动
              </button>
            )}
          </p>
          <p className="text-secondary">
            自动识别失败时使用近似估算。自定义模型别名可按服务说明选择词表。
          </p>
          <p className="text-secondary">
            仅用于当前服务的 {modelId}。
            {openWeb && (
              <button
                type="button"
                onClick={openWeb}
                className="font-medium text-accent hover:underline"
              >
                检测联网能力与管理权限
              </button>
            )}
          </p>
          <p className="text-secondary">
            对话超出窗口时，可能会将较早的消息发给当前模型生成摘要，每轮最多额外调用一次。原文保留在本机。
          </p>
          {!valid && (
            <p role="alert">
              上下文窗口须为 512 到 100000000 的整数。最大输出请留空或填写正整数，至少留出 257 个
              Token。
            </p>
          )}
          <div className="flex gap-2">
            <button type="button" className={uiButton.secondary} onClick={() => void inspect()}>
              从服务读取
            </button>
            <button
              type="button"
              className={uiButton.primary}
              disabled={!valid}
              onClick={() => void save()}
            >
              保存模型设置
            </button>
          </div>
          {notice && <output className="text-secondary">{notice}</output>}
        </fieldset>
      )}
    </div>
  );
}
