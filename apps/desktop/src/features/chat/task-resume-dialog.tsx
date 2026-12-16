import { useEffect, useRef, useState } from "react";
import { SettingsCard, uiButton } from "@kipivo/ui";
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
    <span className="text-[11px] text-secondary tabular-nums">
      {tokenLimit
        ? `剩余 ${Math.max(0, tokenLimit - spent).toLocaleString()} / ${tokenLimit.toLocaleString()} Token`
        : "未设 Token 上限"}
    </span>
  );
}

export function TaskResumeDialog({
  source,
  mode = "resume",
  close,
  resume,
}: {
  source: TaskResumeSource;
  mode?: "resume" | "replay";
  close: () => void;
  resume: (input: ResumeTaskInput) => Promise<void>;
}) {
  const isReplay = mode === "replay";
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
    const request = isReplay
      ? taskClient.previewTaskReplay(source)
      : taskClient.previewTaskResume(source);
    void request
      .then((value) => {
        if (current) setPreview(value);
      })
      .catch((e) => {
        if (current) {
          setError(
            formatAppError(
              e,
              isReplay
                ? "无法按新版计划重放，请确认目标未变更且模型设置有效。"
                : "无法续跑，请检查原计划和模型设置。",
            ),
          );
        }
      });
    return () => {
      current = false;
      live.current = false;
    };
  }, [source, isReplay]);

  const input = preview && resumeRequest(source, preview, checked, requestId);

  async function submit() {
    if (!input || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError("");
    try {
      await resume(input);
    } catch (e) {
      if (live.current) setError(formatAppError(e, "未能确认执行状态。再次提交会复用同一请求。"));
    } finally {
      sendingRef.current = false;
      if (live.current) setSending(false);
    }
  }

  function confirmation(key: string, label: string, risk = false) {
    return (
      <label
        className={`mt-2 flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
          risk ? "border-accent/25 bg-accent/5 text-accent" : "border-line bg-canvas text-ink"
        }`}
      >
        <input
          type="checkbox"
          className="mt-0.5 shrink-0 accent-accent"
          disabled={sending}
          checked={checked.has(key)}
          onChange={(e) => {
            const next = new Set(checked);
            if (e.target.checked) next.add(key);
            else next.delete(key);
            setChecked(next);
          }}
        />
        <span>{label}</span>
      </label>
    );
  }

  return (
    <SettingsDialog title={isReplay ? "确认重放计划" : "确认续跑"} close={close} wide>
      <div className="space-y-4 text-xs leading-relaxed">
        {preview ? (
          <>
            <div className="rounded-xl border border-line bg-canvas px-4 py-3">
              <p className="mb-1 font-medium text-ink">
                {preview.newCalls
                  ? `复用 ${preview.steps.length - preview.newCalls} 步，最多新增 ${preview.newCalls} 次模型调用`
                  : "所有步骤均已保存，只在本机重新生成报告"}
              </p>
              <TaskBudget {...preview} />
              {preview.newCalls > 0 && (
                <p className="mt-1 text-[11px] text-secondary">
                  {isReplay
                    ? "仅重算有变更或受上游影响的步骤，未受影响的步骤直接复用已保存结果。沿用原任务的累计预算。"
                    : "沿用原任务的累计预算。只有依赖全部成功，才会将对应结果发送给下游模型。"}
                </p>
              )}
            </div>

            <SettingsCard>
              <ol className="divide-y divide-line">
                {preview.steps.map(
                  ({ checkpoint: c, needs, modelId, providerId, text, uncertainCallId }) => (
                    <li key={c.stepId} className="px-4 py-3">
                      <div className="flex items-start justify-between gap-3">
                        <span className="min-w-0 font-medium wrap-anywhere text-ink">
                          <span className="mr-1 text-secondary tabular-nums">{c.position}.</span>
                          {text}
                        </span>
                        <span
                          className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                            c.artifactId
                              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                              : needs.length
                                ? "border-line bg-canvas text-secondary"
                                : "border-brand/30 bg-brand/10 text-brand"
                          }`}
                        >
                          {c.artifactId ? "复用" : needs.length ? "依赖就绪后执行" : "执行"}
                        </span>
                      </div>
                      {!c.artifactId && (
                        <p className="mt-1 text-[11px] wrap-anywhere text-secondary">
                          {providerId} · {modelId}
                          {needs.length > 0 && ` · 接收步骤 ${needs.join("、")} 的结果`}
                        </p>
                      )}
                      {uncertainCallId &&
                        confirmation(
                          "call/" + uncertainCallId,
                          `步骤 ${c.position} 的上次请求结果未知，可能已计费。我同意再次发送。`,
                          true,
                        )}
                      {preview.cancelledSteps.includes(c.stepId) &&
                        confirmation("step/" + c.stepId, `重新执行已停止的步骤 ${c.position}`)}
                    </li>
                  ),
                )}
              </ol>
            </SettingsCard>

            {preview.stopped && confirmation("root", "继续我之前停止的任务")}
            <p className="text-[11px] text-secondary">
              将在原问题下保存一个新回答，保留之前的回答和草稿。
            </p>
          </>
        ) : (
          !error && (
            <output className="block py-2 text-secondary">正在校验计划、模型和已保存的结果…</output>
          )
        )}

        {error && (
          <p role="alert" className="rounded-xl bg-hover px-3.5 py-2.5 text-accent">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className={uiButton.secondary} onClick={close}>
            {sending ? "关闭" : "返回"}
          </button>
          <button
            type="button"
            className={uiButton.primary}
            disabled={!input || sending}
            onClick={() => void submit()}
          >
            {sending
              ? "提交中…"
              : preview?.newCalls === 0
                ? "生成报告"
                : isReplay
                  ? "确认重放"
                  : "确认续跑"}
          </button>
        </div>
      </div>
    </SettingsDialog>
  );
}
