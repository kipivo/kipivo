import { useEffect, useState } from "react";
import { Badge, SettingsCard, uiButton, uiField } from "@kipivo/ui";
import { Chat, type ResumeTaskInput, type TaskPlan, type TaskResumeSource } from "../../mygo.gen";
import { SettingsDialog } from "../settings/settings-dialog";
import { CallDetail } from "./model-calls";
import { TaskBudget, TaskResumeDialog } from "./task-resume-dialog";
import { useTaskDetail } from "./useTaskDetail";
import { ArtifactReader, labels, ghostButton, stepBadgeTone } from "./task-presentation";
import { TaskRunDialog } from "./task-run-dialog";

type Props = {
  id: string;
  revision: number;
  active: boolean;
  cursor: number;
  close: () => void;
  jump: (id: string) => void;
  changed: () => void;
  resume: (input: ResumeTaskInput, mode?: "resume" | "replay") => Promise<void>;
};

export function TaskHistory({ id, revision, active, cursor, close, jump, resume, changed }: Props) {
  const { page, current, detail, select, turn, hasPrevious, refresh, error } = useTaskDetail(
    id,
    revision,
    active,
    cursor,
  );
  const [review, setReview] = useState<{
    source: TaskResumeSource;
    mode: "resume" | "replay";
  }>();
  const [currentPlan, setCurrentPlan] = useState<TaskPlan>();
  const [artifact, setArtifact] = useState<{ task: string; id: string }>();
  const [trace, setTrace] = useState("");
  const [call, setCall] = useState("");
  const saved = detail?.steps.filter((s) => s.checkpoint.artifactId).length ?? 0;
  const complete =
    detail?.status === "completed" && !!detail.reportId && saved === detail.steps.length;
  const working = detail && ["queued", "running", "waiting_approval"].includes(detail.status);

  useEffect(() => {
    if (active) return;
    let alive = true;
    void Chat.taskState(id, revision)
      .then((value) => {
        if (alive && value?.plan) setCurrentPlan(value.plan);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [id, revision, active, cursor]);

  const canReplay =
    !!detail &&
    !detail.next &&
    !active &&
    !working &&
    !!currentPlan &&
    currentPlan.revision > 0 &&
    currentPlan.goal.trim() === detail.planGoal.trim() &&
    (currentPlan.anchor !== detail.planAnchor || currentPlan.revision !== detail.planRevision);

  function go(target: string) {
    close();
    jump(target);
  }

  return (
    <SettingsDialog title="计划执行记录" close={close} wide>
      <div className="space-y-4 text-xs">
        {error ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-xl border border-accent/25 bg-accent/5 px-4 py-3"
          >
            <p className="text-accent">{error}</p>
            <button type="button" className={uiButton.secondary} onClick={refresh}>
              重试
            </button>
          </div>
        ) : !page ? (
          <output className="block py-2 text-secondary">读取中…</output>
        ) : !current ? (
          <p className="rounded-xl border border-line bg-canvas px-4 py-4 text-center text-secondary">
            暂无记录。通过「并行任务」执行计划后，可在这里查看结果或继续未完成的步骤。
          </p>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <select
                aria-label="选择计划任务"
                className={uiField + " flex-1 truncate"}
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
                <button type="button" className={uiButton.secondary} onClick={() => turn()}>
                  较新
                </button>
              )}
              {page.next && (
                <button
                  type="button"
                  className={uiButton.secondary}
                  onClick={() => turn(page.next)}
                >
                  更早
                </button>
              )}
            </div>

            {!detail ? (
              <output className="block py-2 text-secondary">正在打开执行记录…</output>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p aria-live="polite" className="font-medium text-ink tabular-nums">
                    第 {detail.attemptNo} 次执行
                    {detail.kind === "replay"
                      ? "（重放）"
                      : detail.kind === "resume"
                        ? "（续跑）"
                        : ""}
                    {" · "}
                    {labels[detail.status] ?? detail.status} · 已保存 {saved}/{detail.steps.length}{" "}
                    步
                  </p>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className={ghostButton}
                      onClick={() => setTrace(detail.runId)}
                    >
                      查看轨迹
                    </button>
                    {detail.previous && (
                      <button
                        type="button"
                        className={ghostButton}
                        onClick={() => select(current.taskId, detail.previous)}
                      >
                        上一次
                      </button>
                    )}
                    {detail.next && (
                      <button
                        type="button"
                        className={ghostButton}
                        onClick={() =>
                          select(current.taskId, detail.next === current.runId ? "" : detail.next)
                        }
                      >
                        下一次
                      </button>
                    )}
                  </div>
                </div>

                <SettingsCard>
                  <ol className="divide-y divide-line">
                    {detail.steps.map(({ checkpoint: c, text, providerId, modelId, needs }) => (
                      <li key={c.stepId} className="space-y-2 px-4 py-3">
                        <div className="flex items-start justify-between gap-3">
                          <span className="min-w-0 font-medium wrap-anywhere text-ink">
                            <span className="mr-1 text-secondary tabular-nums">{c.position}.</span>
                            {text}
                          </span>
                          <Badge
                            tone={stepBadgeTone(c.state, !!c.artifactId)}
                            dot
                            live={c.state === "dispatched" || c.state === "running"}
                          >
                            {labels[c.state] ?? c.state}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="min-w-0 text-[11px] wrap-anywhere text-secondary tabular-nums">
                            {modelId && `${providerId} · ${modelId}`}
                            {needs.length > 0 && ` · 依赖 ${needs.join("、")}`}
                            {c.charged > 0 && ` · 计入 ${c.charged} Token`}
                          </p>
                          <div className="flex items-center gap-1">
                            {c.artifactId && (
                              <button
                                type="button"
                                className={ghostButton}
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
                                className={ghostButton}
                                onClick={() => setCall(c.modelCallId)}
                              >
                                调用详情
                              </button>
                            )}
                            {c.state === "reused" && (
                              <button
                                type="button"
                                className={ghostButton}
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
                </SettingsCard>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <TaskBudget {...detail} />
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      className={ghostButton}
                      onClick={() => go(current.inputMessageId)}
                    >
                      回到原问题
                    </button>
                    {detail.reportId && (
                      <button
                        type="button"
                        className={ghostButton}
                        onClick={() => setArtifact({ task: current.taskId, id: detail.reportId })}
                      >
                        查看报告
                      </button>
                    )}
                    {detail.reportMessageId && (
                      <button
                        type="button"
                        className={ghostButton}
                        onClick={() => go(detail.reportMessageId)}
                      >
                        定位回答
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
                  <p className="text-[11px] leading-relaxed text-secondary">
                    {detail.next
                      ? "仅最近一次执行可续跑或重放。"
                      : active || working
                        ? "执行结束后可检查未完成的步骤。"
                        : canReplay
                          ? "当前计划已修订。可按新版计划重放，仅重算受影响的步骤，未变更步骤直接复用。"
                          : complete
                            ? "全部步骤已保存。"
                            : "沿用原计划和模型。已保存的步骤无需再次付费。"}
                    <br />
                    删除对话会同时删除执行记录和结果。
                  </p>
                  <div className="flex shrink-0 items-center gap-2">
                    {canReplay && (
                      <button
                        type="button"
                        className={complete ? uiButton.primary : uiButton.secondary}
                        onClick={() =>
                          setReview({
                            mode: "replay",
                            source: {
                              conversationId: id,
                              taskId: current.taskId,
                              sourceRunId: detail.runId,
                              expectedRevision: revision,
                            },
                          })
                        }
                      >
                        按新版计划重放
                      </button>
                    )}
                    {!detail.next && !complete && !active && !working && (
                      <button
                        type="button"
                        className={uiButton.primary}
                        onClick={() =>
                          setReview({
                            mode: "resume",
                            source: {
                              conversationId: id,
                              taskId: current.taskId,
                              sourceRunId: detail.runId,
                              expectedRevision: revision,
                            },
                          })
                        }
                      >
                        预览续跑
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </div>

      {trace && current && (
        <TaskRunDialog
          id={id}
          header={current}
          initialRun={trace}
          revision={revision}
          active={active}
          close={() => setTrace("")}
          restored={(plan) => {
            setCurrentPlan(plan);
            setTrace("");
            select(current.taskId);
            changed();
          }}
        />
      )}
      {review && (
        <TaskResumeDialog
          source={review.source}
          mode={review.mode}
          close={() => {
            setReview(undefined);
            refresh();
          }}
          resume={async (input) => {
            await resume(input, review.mode);
            setReview((currentReview) => (currentReview === review ? undefined : currentReview));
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
        <SettingsDialog title="模型调用详情" close={() => setCall("")} wide>
          <CallDetail id={id} callId={call} />
        </SettingsDialog>
      )}
    </SettingsDialog>
  );
}
