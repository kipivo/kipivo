import { useState } from "react";
import { SettingsCard, uiButton, uiField } from "@kipivo/ui";
import type {
  PlanStep,
  TaskComparison,
  TaskRunView,
  TaskStepView,
  TaskPlan,
  TaskRestoreSource,
} from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";
import { taskClient } from "../tasks/bridge";
import { useTaskRead } from "./useTaskRead";
import { ArtifactText, labels, ghostButton, TaskDialog } from "./task-presentation";

const changes: Record<string, string> = {
  inserted: "新增",
  removed: "移除",
  moved: "位置改变",
  edited: "指令改变",
  dependencies: "依赖改变",
  completion: "勾选状态改变",
  provider: "服务改变",
  model: "模型改变",
  called: "新调用",
  ...labels,
};

export function AttemptSummary({ run }: { run: TaskRunView }) {
  const { usage } = run;
  return (
    <div className="space-y-1.5 rounded-xl border border-line bg-canvas p-3 text-xs text-secondary tabular-nums">
      <p className="font-medium text-ink">
        第 {run.attemptNo} 次 · {labels[run.kind]} · {labels[run.status] ?? run.status}
      </p>
      <p>
        {usage.calls} 次调用 ·{" "}
        {run.elapsedMs < 0 ? "用时未知" : run.elapsedMs.toLocaleString() + " ms"}
      </p>
      <p>
        已报告 {usage.reportedInput.toLocaleString()} 入 / {usage.reportedOutput.toLocaleString()}{" "}
        出{usage.unmeasured > 0 && " · " + usage.unmeasured + " 次用量不完整"}
      </p>
      <p>
        计入预算 {usage.charged.toLocaleString()} Token
        {usage.retained > 0 && " · 其中预扣 " + usage.retained.toLocaleString()}
      </p>
    </div>
  );
}

function Instruction({ step, position }: { step: PlanStep; position: number }) {
  return (
    <>
      {position}. {step.text}
      {step.done ? " · 已完成" : step.inProgress ? " · 进行中" : ""}
      {!!step.dependsOn?.length && (
        <span className="text-secondary"> · 依赖 {step.dependsOn.join("、")}</span>
      )}
    </>
  );
}

// Keep the same row order as the evidence below, even when a step was
// inserted, deleted or moved. Never infer missing text from the current plan.
function Instructions({ id, comparison }: { id: string; comparison: TaskComparison }) {
  const runs = [comparison.before, comparison.after];
  const versions = runs.map((run) => ({ anchor: run.planAnchor, revision: run.planRevision }));
  const { value, error } = useTaskRead(
    JSON.stringify([id, versions]),
    (signal) => taskClient.query("plans", { conversationId: id, versions }, signal),
    false,
  );
  return (
    <ol aria-label="历史计划指令" className="divide-y divide-line rounded-xl border border-line">
      {comparison.differences.map(({ stepId }) => (
        <li key={stepId} className="grid grid-cols-2 gap-3 p-3 leading-relaxed wrap-anywhere">
          {runs.map((run, i) => {
            const step = run.steps.find((s) => s.checkpoint.stepId === stepId);
            const saved = value?.[i]?.steps.find((s) => s.id === stepId);
            return (
              <div key={run.runId} className="min-w-0">
                {!step ? (
                  <span className="text-secondary">无此步骤</span>
                ) : error || (value && !saved) ? (
                  <span className="text-secondary">缺少此版指令</span>
                ) : saved ? (
                  <Instruction step={saved} position={step.checkpoint.position} />
                ) : (
                  <output>读取中…</output>
                )}
              </div>
            );
          })}
        </li>
      ))}
    </ol>
  );
}

function PlanSteps({ plan, against }: { plan: TaskPlan; against?: TaskPlan }) {
  return (
    <ol className="space-y-2 leading-relaxed wrap-anywhere">
      {plan.steps.map((s, i) => {
        const other = against?.steps[i];
        const different =
          against &&
          (!other ||
            other.id !== s.id ||
            other.text !== s.text ||
            other.done !== s.done ||
            other.inProgress !== s.inProgress ||
            String(other.dependsOn) !== String(s.dependsOn));
        return (
          <li key={s.id ?? i} className={different ? "rounded-lg bg-hover p-2 font-medium" : "p-2"}>
            <Instruction step={s} position={i + 1} />
          </li>
        );
      })}
    </ol>
  );
}

export function RestoreDialog({
  source,
  close,
  restored,
}: {
  source: TaskRestoreSource;
  close: () => void;
  restored: (plan: TaskPlan) => void;
}) {
  const { value, error } = useTaskRead(
    JSON.stringify(source),
    (signal) => taskClient.previewRestore.with({ signal })(source),
    false,
  );
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  async function save() {
    if (!value || saving) return;
    setSaving(true);
    try {
      restored(await taskClient.restorePlan(source, value.previewHash));
    } catch (e) {
      setFailure(formatAppError(e, "当前计划已改变，请重新预览。"));
      setSaving(false);
    }
  }
  return (
    <TaskDialog
      title="恢复历史计划"
      close={() => {
        if (!saving) close();
      }}
    >
      {(failure || error) && (
        <p role="alert" className="text-accent">
          {failure || error}
        </p>
      )}
      {!value && !error && <output>正在核对当前计划…</output>}
      {value && (
        <>
          <p className="text-sm font-medium wrap-anywhere">{value.historical.goal}</p>
          <p className="text-secondary">
            高亮处有改动。保存会在当前计划上新增一个修订，保留历史结果和累计预算。此次操作不会发起模型调用，执行前还需要单独确认重放。
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <SettingsCard>
              <div className="p-3">
                <h3 className="mb-2 font-medium">当前计划 · v{value.current.revision}</h3>
                <PlanSteps plan={value.current} against={value.historical} />
              </div>
            </SettingsCard>
            <SettingsCard>
              <div className="p-3">
                <h3 className="mb-2 font-medium">要恢复的计划 · v{value.historical.revision}</h3>
                <PlanSteps plan={value.historical} against={value.current} />
              </div>
            </SettingsCard>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" disabled={saving} className={uiButton.secondary} onClick={close}>
              取消
            </button>
            <button
              type="button"
              disabled={saving || !!failure}
              className={uiButton.primary}
              onClick={() => void save()}
            >
              确认保存为新修订
            </button>
          </div>
        </>
      )}
    </TaskDialog>
  );
}

function StepSide({ step }: { step?: TaskStepView }) {
  if (!step) return <span className="text-secondary">无此步骤</span>;
  const c = step.checkpoint;
  return (
    <div className="min-w-0 space-y-1 wrap-anywhere">
      <p className="font-medium">
        步骤 {c.position} · {labels[c.state] ?? c.state}
      </p>
      <p className="text-secondary">
        {step.modelId ? step.providerId + " · " + step.modelId : "未记录模型"}
        {step.needs.length > 0 && " · 依赖 " + step.needs.join("、")}
      </p>
      <p className="text-secondary tabular-nums">
        {c.modelCallId ? 1 : 0} 次调用 · 计入 {c.charged} Token
      </p>
    </div>
  );
}

function ResultPair({ id, task, versions }: { id: string; task: string; versions: string[] }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      {versions.map((artifact, i) => (
        <div key={i === 0 ? "before" : "after"} className="min-w-0">
          {artifact ? (
            <ArtifactText key={artifact} id={id} task={task} artifact={artifact} />
          ) : (
            <span className="text-secondary">没有可用结果</span>
          )}
        </div>
      ))}
    </div>
  );
}

export function TaskComparisonPanel({
  id,
  task,
  last,
  inspect,
}: {
  id: string;
  task: string;
  last: number;
  inspect: (id: string) => void;
}) {
  const [pair, setPair] = useState<[number, number]>([last - 1, last]);
  const [left, setLeft] = useState(String(last - 1));
  const [right, setRight] = useState(String(last));
  const [instructions, setInstructions] = useState(false);
  const [open, setOpen] = useState("");
  const { value, error, refresh } = useTaskRead(
    JSON.stringify([id, task, ...pair]),
    (signal) =>
      taskClient.query(
        "compare",
        {
          conversationId: id,
          taskId: task,
          before: pair[0],
          after: pair[1],
        },
        signal,
      ),
    false,
  );
  const runs = value ? [value.before, value.after] : [];
  return (
    <>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (Number(left) === Number(right)) return;
          setPair([Number(left), Number(right)]);
          setOpen("");
          setInstructions(false);
        }}
      >
        <label>
          基准执行{" "}
          <input
            className={uiField + " w-20"}
            type="number"
            min={1}
            max={last}
            required
            value={left}
            onChange={(e) => setLeft(e.target.value)}
          />
        </label>
        <label>
          对比执行{" "}
          <input
            className={uiField + " w-20"}
            type="number"
            min={1}
            max={last}
            required
            value={right}
            onChange={(e) => setRight(e.target.value)}
          />
        </label>
        <button
          type="submit"
          className={uiButton.secondary}
          disabled={Number(left) === Number(right)}
        >
          对比
        </button>
        <span className="text-secondary">可选第 1 至 {last} 次已结束的执行</span>
      </form>
      {error ? (
        <p role="alert" className="text-accent">
          {error}
          <button type="button" className={ghostButton} onClick={refresh}>
            刷新
          </button>
        </p>
      ) : !value ? (
        <output>正在对比执行记录…</output>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            {runs.map((run) => (
              <div key={run.runId} className="min-w-0 space-y-1">
                <AttemptSummary run={run} />
                <button type="button" className={ghostButton} onClick={() => inspect(run.runId)}>
                  查看第 {run.attemptNo} 次轨迹
                </button>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-secondary">
            <p className="mr-auto">
              任务累计 {value.spent.toLocaleString()}
              {value.tokenLimit ? " / " + value.tokenLimit.toLocaleString() : ""} Token
            </p>
            <button
              type="button"
              className={uiButton.secondary}
              onClick={() => setInstructions((v) => !v)}
            >
              {instructions ? "收起指令" : "对比计划指令"}
            </button>
            {runs.some((r) => r.reportId) && (
              <button
                type="button"
                className={uiButton.secondary}
                onClick={() => setOpen((v) => (v === "report" ? "" : "report"))}
              >
                {open === "report" ? "收起报告" : "对比报告"}
              </button>
            )}
          </div>
          {instructions && <Instructions id={id} comparison={value} />}
          {open === "report" && (
            <ResultPair id={id} task={task} versions={runs.map((r) => r.reportId)} />
          )}
          <SettingsCard>
            <ul className="divide-y divide-line">
              {value.differences.map((d) => {
                const [a, b] = runs.map((r) =>
                  r.steps.find((s) => s.checkpoint.stepId === d.stepId),
                );
                const versions = [a?.checkpoint.artifactId ?? "", b?.checkpoint.artifactId ?? ""];
                return (
                  <li key={d.stepId} className="space-y-2 px-4 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-secondary">
                        {d.changes.map((k) => changes[k] ?? k).join(" · ") || "无变更"}
                      </span>
                      {versions.some(Boolean) && (
                        <button
                          type="button"
                          className={ghostButton}
                          onClick={() => setOpen((v) => (v === d.stepId ? "" : d.stepId))}
                        >
                          {open === d.stepId ? "收起结果" : "对比结果"}
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <StepSide step={a} />
                      <StepSide step={b} />
                    </div>
                    {open === d.stepId && <ResultPair id={id} task={task} versions={versions} />}
                  </li>
                );
              })}
            </ul>
          </SettingsCard>
        </>
      )}
    </>
  );
}
