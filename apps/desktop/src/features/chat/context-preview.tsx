import { localZone } from "../schedules/schedule";
import { chatClient } from "./bridge";
import { useLatestRead } from "../../lib/useLatestRead";
import { useState } from "react";
import type { ContextPreview as Preview } from "../../mygo.gen";

const planViews: Record<string, string> = {
  full: "完整计划",
  next: "目标与下一步",
  goal: "仅目标",
  omitted: "计划未纳入",
};
export function BudgetSummary({
  value,
}: {
  value: Pick<
    Preview,
    | "counter"
    | "planView"
    | "inputCapacity"
    | "memoryOmitted"
    | "attachmentOmitted"
    | "attachmentTrimmed"
  >;
}) {
  const notes = [
    value.inputCapacity > 0 ? "可用输入 " + value.inputCapacity + " Token" : null,
    value.counter === "estimate" ? "近似计数" : value.counter,
    value.planView ? planViews[value.planView] : null,
    value.memoryOmitted > 0 ? "省略 " + value.memoryOmitted + " 条记忆" : null,
    value.attachmentOmitted > 0 ? "省略 " + value.attachmentOmitted + " 个附件" : null,
    value.attachmentTrimmed > 0 ? "截取 " + value.attachmentTrimmed + " 个附件" : null,
  ].filter(Boolean);
  return notes.length ? <p className="mt-1 text-secondary">{notes.join(" · ")}</p> : null;
}
export function ContextPreview({
  id,
  providerId,
  modelId,
  draft,
  editing,
}: {
  id: string;
  providerId: string;
  modelId: string;
  draft: string;
  editing: boolean;
}) {
  const [snapshot, setSnapshot] = useState<{
    id: string;
    providerId: string;
    modelId: string;
    draft: string;
    value: Preview;
  } | null>(null);
  const preview =
    snapshot?.id === id &&
    snapshot.providerId === providerId &&
    snapshot.modelId === modelId &&
    snapshot.draft === draft
      ? snapshot.value
      : null;
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const read = useLatestRead();
  async function show() {
    if (preview) {
      setSnapshot(null);
      return;
    }
    const signal = read.start();
    setBusy(true);
    setError(false);
    try {
      const value = await chatClient.query(
        "context.preview",
        {
          conversationId: id,
          providerId,
          modelId,
          draft,
          editing,
          scheduleTimezone: editing ? undefined : localZone(),
        },
        signal,
      );
      if (!signal.aborted) setSnapshot({ id, providerId, modelId, draft, value });
    } catch {
      if (!signal.aborted) setError(true);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <div>
      <button
        type="button"
        disabled={busy}
        className="rounded-full px-2 py-1 text-xs hover:bg-hover"
        onClick={() => void show()}
      >
        {preview ? "收起上下文" : "上下文"}
      </button>
      {(preview || error) && (
        <div className="absolute inset-x-0 bottom-full z-20 max-h-[35dvh] overflow-auto rounded-xl border border-line bg-surface p-3 text-xs shadow-lg">
          {preview ? (
            <>
              <strong>
                预计 {preview.estimatedTokens} / {preview.window} Token
              </strong>{" "}
              · 保留 {preview.retained} 条原文
              {preview.summarized > 0 && (
                <>
                  ，{preview.summaryPending ? "预计摘要" : "复用摘要"} {preview.summarized} 条
                </>
              )}
              ，省略 {preview.omitted} 条
              <BudgetSummary value={preview} />
              {preview.summaryPending && (
                <p className="mt-2">
                  发送时会额外调用一次当前模型，压缩较早的对话，可能产生费用。上方估算包含摘要预留空间。若压缩失败，将只保留能放入窗口的最近对话。
                </p>
              )}
              <p className="mt-2 whitespace-pre-wrap wrap-anywhere">
                {preview.instructions || "未添加指令、记忆或附件"}
              </p>
              {preview.expandedPrompt && (
                <section className="mt-3 border-t border-line pt-2">
                  <strong>展开后的提示词</strong>
                  <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{preview.expandedPrompt}</p>
                </section>
              )}
            </>
          ) : (
            <button onClick={() => setError(false)}>
              无法预览，请检查模型、附件或上下文长度。关闭
            </button>
          )}
        </div>
      )}
    </div>
  );
}
