import { useEffect, useState } from "react";
import type { ResumeTaskInput, TaskResumeSource } from "../../mygo.gen";
import { SettingsDialog } from "../settings/settings-dialog";
import { taskClient } from "./bridge";
import { CallDetail } from "./model-calls";
import { TaskBudget, TaskResumeDialog } from "./task-resume-dialog";
import { useTaskDetail } from "./useTaskDetail";

const labels: Record<string, string> = {
  pending: "未执行",
  dispatched: "请求中",
  succeeded: "已保存",
  reused: "已复用",
  failed: "失败",
  blocked: "依赖未满足",
  uncertain: "结果未知",
  cancelled: "已停止",
  queued: "等待中",
  running: "执行中",
  completed: "已结束",
  interrupted: "已中断",
};
const link =
  "text-xs font-medium text-secondary hover:text-ink hover:underline disabled:opacity-40";
const action =
  "rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-hover disabled:opacity-40";

function ArtifactReader({
  id,
  task,
  artifact,
  close,
}: {
  id: string;
  task: string;
  artifact: string;
  close: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<{ text: string; next: number }>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = true;
    void taskClient
      .readTaskArtifact(id, task, artifact, offset, 32768)
      .then((value) => {
        if (current)
          setPage((prev) => ({ text: (prev?.text ?? "") + value.text, next: value.next }));
      })
      .catch(() => {
        if (current) setError(true);
      });
    return () => {
      current = false;
    };
  }, [id, task, artifact, offset]);
  return (
    <SettingsDialog title="已保存的结果" close={close} wide>
      <div className="space-y-3 text-xs">
        {page && (
          <p className="wrap-anywhere whitespace-pre-wrap text-sm leading-relaxed">{page.text}</p>
        )}
        {error ? (
          <p role="alert">无法读取或校验结果，请关闭后重试。</p>
        ) : !page || (page.next > 0 && page.next === offset) ? (
          <output>读取中…</output>
        ) : (
          page.next > 0 && (
            <button type="button" className={action} onClick={() => setOffset(page.next)}>
              继续读取
            </button>
          )
        )}
      </div>
    </SettingsDialog>
  );
}

type Props = {
  id: string;
  revision: number;
  active: boolean;
  cursor: number;
  close: () => void;
  jump: (id: string) => void;
  resume: (input: ResumeTaskInput) => Promise<void>;
};
export function TaskHistory({ id, revision, active, cursor, close, jump, resume }: Props) {
  const { page, current, detail, select, turn, hasPrevious, refresh, error } = useTaskDetail(
    id,
    revision,
    active,
    cursor,
  );
  const [review, setReview] = useState<TaskResumeSource>();
  const [artifact, setArtifact] = useState<{ task: string; id: string }>();
  const [call, setCall] = useState("");
  const saved = detail?.steps.filter((s) => s.checkpoint.artifactId).length ?? 0;
  const complete = detail?.status === "completed" && saved === detail.steps.length;
  const working = detail && ["queued", "running", "waiting_approval"].includes(detail.status);
  function go(target: string) {
    close();
    jump(target);
  }
  return (
    <>
      <SettingsDialog title="计划执行记录" close={close} wide>
        <div className="space-y-4 text-xs">
          {error ? (
            <div role="alert" className="space-y-2">
              <p>{error}</p>
              <button type="button" className={action} onClick={refresh}>
                重试
              </button>
            </div>
          ) : !page ? (
            <output>读取中…</output>
          ) : !current ? (
            <p className="text-secondary">
              暂无记录。通过「并行任务」执行计划后，可在这里查看结果或继续未完成的步骤。
            </p>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <select
                  aria-label="选择计划任务"
                  className="min-w-0 flex-1 truncate rounded-lg border border-line bg-canvas px-3 py-2"
                  value={current.taskId}
                  onChange={(e) => select(e.target.value)}
                >
                  {page.items.map((h) => (
                    <option key={h.taskId} value={h.taskId}>
                      {h.goal || "计划"} · v{h.planRevision} · {h.saved}/{h.total} 步
                      {h.uncertain ? ` · ${h.uncertain} 步待确认` : ""} · {h.taskId.slice(-6)}
                    </option>
                  ))}
                </select>
                {hasPrevious && (
                  <button type="button" className={link} onClick={() => turn()}>
                    较新
                  </button>
                )}
                {page.next && (
                  <button type="button" className={link} onClick={() => turn(page.next)}>
                    更早
                  </button>
                )}
              </div>
              {!detail ? (
                <output>正在打开执行记录…</output>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p aria-live="polite" className="font-medium">
                      第 {detail.attemptNo} 次执行 · {labels[detail.status] ?? detail.status} ·
                      已保存 {saved}/{detail.steps.length} 步
                    </p>
                    <div className="flex gap-3">
                      {detail.previous && (
                        <button
                          type="button"
                          className={link}
                          onClick={() => select(current.taskId, detail.previous)}
                        >
                          上一次
                        </button>
                      )}
                      {detail.next && (
                        <button
                          type="button"
                          className={link}
                          onClick={() =>
                            select(current.taskId, detail.next === current.runId ? "" : detail.next)
                          }
                        >
                          下一次
                        </button>
                      )}
                    </div>
                  </div>
                  <ol className="divide-y divide-line overflow-hidden rounded-xl border border-line">
                    {detail.steps.map(({ checkpoint: c, text, providerId, modelId, needs }) => (
                      <li key={c.stepId} className="space-y-1.5 px-3.5 py-3">
                        <div className="flex items-start justify-between gap-3">
                          <span className="min-w-0 wrap-anywhere">
                            {c.position}. {text}
                          </span>
                          <span
                            className={`shrink-0 ${c.artifactId ? "text-emerald-600" : c.state === "pending" ? "text-secondary" : "text-accent"}`}
                          >
                            {labels[c.state] ?? c.state}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="min-w-0 wrap-anywhere text-secondary">
                            {modelId && `${providerId} · ${modelId}`}
                            {needs.length > 0 && ` · 依赖 ${needs.join("、")}`}
                            {c.charged > 0 && ` · 计入 ${c.charged} Token`}
                          </p>
                          <div className="flex gap-3">
                            {c.artifactId && (
                              <button
                                type="button"
                                className={link}
                                onClick={() =>
                                  setArtifact({ task: current.taskId, id: c.artifactId })
                                }
                              >
                                查看结果
                              </button>
                            )}
                            {c.modelCallId && (
                              <button
                                type="button"
                                className={link}
                                onClick={() => setCall(c.modelCallId)}
                              >
                                调用详情
                              </button>
                            )}
                            {c.state === "reused" && (
                              <button
                                type="button"
                                className={link}
                                onClick={() => select(current.taskId, c.producerRunId)}
                              >
                                来源记录
                              </button>
                            )}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ol>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <TaskBudget {...detail} />
                    <div className="flex flex-wrap gap-3">
                      <button
                        type="button"
                        className={link}
                        onClick={() => go(current.inputMessageId)}
                      >
                        回到原问题
                      </button>
                      {detail.reportId && (
                        <button
                          type="button"
                          className={link}
                          onClick={() => setArtifact({ task: current.taskId, id: detail.reportId })}
                        >
                          查看报告
                        </button>
                      )}
                      {detail.reportMessageId && (
                        <button
                          type="button"
                          className={link}
                          onClick={() => go(detail.reportMessageId)}
                        >
                          定位回答
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
                    <p className="text-secondary">
                      {detail.next
                        ? "仅最近一次执行可续跑。"
                        : active || working
                          ? "执行结束后可检查未完成的步骤。"
                          : complete
                            ? "全部步骤已保存。"
                            : "沿用原计划和模型。已保存的步骤无需再次付费。"}
                      <br />
                      删除对话会同时删除执行记录和结果。
                    </p>
                    {!detail.next && !complete && !active && !working && (
                      <button
                        type="button"
                        className="shrink-0 rounded-lg bg-ink px-3 py-2 font-medium text-canvas"
                        onClick={() =>
                          setReview({
                            conversationId: id,
                            taskId: current.taskId,
                            sourceRunId: detail.runId,
                            expectedRevision: revision,
                          })
                        }
                      >
                        预览续跑
                      </button>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </SettingsDialog>
      {review && (
        <TaskResumeDialog
          source={review}
          close={() => {
            setReview(undefined);
            refresh();
          }}
          resume={async (input) => {
            await resume(input);
            setReview((current) => (current === review ? undefined : current));
            refresh();
          }}
        />
      )}
      {artifact && (
        <ArtifactReader
          id={id}
          task={artifact.task}
          artifact={artifact.id}
          close={() => setArtifact(undefined)}
        />
      )}
      {call && (
        <SettingsDialog title="模型调用详情" close={() => setCall("")}>
          <CallDetail id={id} callId={call} />
        </SettingsDialog>
      )}
    </>
  );
}
