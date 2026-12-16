import { useEffect, useRef, useState } from "react";
import { formatAppError } from "../../lib/app-error";
import type { ResumeTaskInput, TaskResumePreview, TaskResumeSource } from "../../mygo.gen";
import { SettingsDialog } from "../settings/settings-dialog";
import { taskClient } from "./bridge";

function resumeRequest(
  source: TaskResumeSource,
  preview: TaskResumePreview,
  checked: Set<string>,
  clientRequestId: string,
): ResumeTaskInput | undefined {
  if (
    (preview.stopped && !checked.has("root")) ||
    preview.unknownCalls.some((id) => !checked.has("call/" + id)) ||
    preview.cancelledSteps.some((id) => !checked.has("step/" + id))
  )
    return;
  return {
    source,
    previewHash: preview.previewHash,
    clientRequestId,
    restartStoppedTask: preview.stopped,
    restartCancelledStepIds: preview.cancelledSteps,
    acknowledgedCallIds: preview.unknownCalls,
  };
}

export function TaskBudget({ tokenLimit, spent }: { tokenLimit: number; spent: number }) {
  return (
    <span className="tabular-nums text-secondary">
      {tokenLimit
        ? `剩余 ${Math.max(0, tokenLimit - spent).toLocaleString()} / ${tokenLimit.toLocaleString()} Token`
        : "未设 Token 上限"}
    </span>
  );
}

export function TaskResumeDialog({
  source,
  close,
  accepted,
}: {
  source: TaskResumeSource;
  close: () => void;
  accepted: () => void;
}) {
  const [preview, setPreview] = useState<TaskResumePreview>();
  const [error, setError] = useState("");
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [requestId] = useState(() => crypto.randomUUID());
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const live = useRef(false);
  useEffect(() => {
    let current = true;
    live.current = true;
    void taskClient
      .previewTaskResume(source)
      .then((value) => {
        if (current) setPreview(value);
      })
      .catch((e) => {
        if (current) setError(formatAppError(e, "无法续跑，请检查原计划和模型设置。"));
      });
    return () => {
      current = false;
      live.current = false;
    };
  }, [source]);
  const input = preview && resumeRequest(source, preview, checked, requestId);
  async function submit() {
    if (!input || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError("");
    try {
      try {
        await taskClient.resumeTask(input);
      } catch (error) {
        if (
          !live.current ||
          !(await taskClient.acceptedRun(source.conversationId, input.clientRequestId))
        )
          throw error;
      }
      if (live.current) accepted();
    } catch (e) {
      if (live.current) setError(formatAppError(e, "未能确认执行状态。再次提交会复用同一请求。"));
    } finally {
      sendingRef.current = false;
      if (live.current) setSending(false);
    }
  }
  function confirmation(key: string, label: string) {
    return (
      <label className="mt-2 flex cursor-pointer items-start gap-2 text-ink">
        <input
          type="checkbox"
          className="mt-0.5 shrink-0"
          disabled={sending}
          checked={checked.has(key)}
          onChange={(e) => {
            const next = new Set(checked);
            if (e.target.checked) next.add(key);
            else next.delete(key);
            setChecked(next);
          }}
        />
        {label}
      </label>
    );
  }
  return (
    <SettingsDialog title="确认续跑" close={close}>
      <div className="space-y-4 text-xs leading-relaxed">
        {preview ? (
          <>
            <div className="rounded-xl bg-hover px-3.5 py-3">
              <p className="mb-1 font-medium">
                {preview.newCalls
                  ? `复用 ${preview.steps.length - preview.newCalls} 步，最多新增 ${preview.newCalls} 次模型调用`
                  : "所有步骤均已保存，只在本机重新生成报告"}
              </p>
              <TaskBudget {...preview} />
              {preview.newCalls > 0 && (
                <p className="mt-1 text-secondary">
                  沿用原任务的累计预算。只有依赖全部成功，才会将对应结果发送给下游模型。
                </p>
              )}
            </div>
            <ol className="divide-y divide-line">
              {preview.steps.map(
                ({ checkpoint: c, needs, modelId, providerId, text, uncertainCallId }) => (
                  <li key={c.stepId} className="py-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <span className="min-w-0 wrap-anywhere">
                        {c.position}. {text}
                      </span>
                      <span className="shrink-0 font-medium">
                        {c.artifactId ? "复用" : needs.length ? "依赖就绪后执行" : "执行"}
                      </span>
                    </div>
                    {!c.artifactId && (
                      <p className="mt-1 wrap-anywhere text-secondary">
                        {providerId} · {modelId}
                        {needs.length > 0 && ` · 接收步骤 ${needs.join("、")} 的结果`}
                      </p>
                    )}
                    {uncertainCallId &&
                      confirmation(
                        "call/" + uncertainCallId,
                        `步骤 ${c.position} 的上次请求结果未知，可能已计费。我同意再次发送。`,
                      )}
                    {preview.cancelledSteps.includes(c.stepId) &&
                      confirmation("step/" + c.stepId, `重新执行已停止的步骤 ${c.position}`)}
                  </li>
                ),
              )}
            </ol>
            {preview.stopped && confirmation("root", "继续我之前停止的任务")}
            <p className="text-secondary">将在原问题下保存一个新回答，保留之前的回答和草稿。</p>
          </>
        ) : (
          !error && <output>正在校验计划、模型和已保存的结果…</output>
        )}
        {error && (
          <p role="alert" className="text-accent">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className="rounded-lg border border-line px-3 py-2 hover:bg-hover"
            onClick={close}
          >
            {sending ? "关闭" : "返回"}
          </button>
          <button
            type="button"
            className="rounded-lg bg-ink px-3 py-2 text-canvas disabled:opacity-50"
            disabled={!input || sending}
            onClick={() => void submit()}
          >
            {sending ? "提交中…" : preview?.newCalls === 0 ? "生成报告" : "确认续跑"}
          </button>
        </div>
      </div>
    </SettingsDialog>
  );
}
