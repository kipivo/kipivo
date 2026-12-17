import { useState } from "react";
import { Badge, SettingsCard, uiButton } from "@kipivo/ui";
import { Columns2, RotateCcw } from "@kipivo/ui/icons";
import type {
  TaskHeader,
  TaskPlan,
  TaskRestoreSource,
  TaskRunView,
  TaskStepView,
  TaskTraceEvent,
  TaskTracePage,
} from "../../mygo.gen";
import { taskClient } from "../tasks/bridge";
import {
  ArtifactReader,
  ghostButton,
  labels,
  stepBadgeTone,
  TaskDialog,
} from "./task-presentation";
import { AttemptSummary, RestoreDialog, TaskComparisonPanel } from "./task-comparison";
import { useTaskRead } from "./useTaskRead";

const eventNames: Record<string, string> = {
  "run.started": "开始执行",
  "message.appended": "写入回答",
  "tool.requested": "请求步骤",
  "approval.required": "请求审批",
  "tool.finished": "步骤结束",
  "run.usage": "记录用量",
  "run.completed": "执行结束",
  "run.failed": "执行失败",
  "run.cancelled": "已停止",
  "run.interrupted": "执行中断",
};

function EventList({
  id,
  task,
  view,
  first,
  reconcile,
}: {
  id: string;
  task: string;
  view: TaskRunView;
  first: TaskTracePage;
  reconcile: () => void;
}) {
  const [cursor, setCursor] = useState<{ after: number; through: number; missing: boolean }>();
  const after = cursor?.after ?? 0;
  const through = cursor?.through ?? first.through;
  const {
    value: page,
    error,
    refresh,
  } = useTaskRead(
    cursor ? JSON.stringify([id, task, view.runId, after, through]) : null,
    (signal) =>
      taskClient.query(
        "trace",
        {
          conversationId: id,
          taskId: task,
          runId: view.runId,
          after,
          through,
        },
        signal,
      ),
    false,
  );
  const value = cursor ? page : first;
  const last = value?.events.at(-1)?.seq ?? after;
  function describe(e: TaskTraceEvent) {
    const s = view.steps.find((step) => step.checkpoint.position === e.step);
    return (
      <>
        <span>
          {eventNames[e.kind] ?? "其他事件"}
          {e.outcome ? " · " + (labels[e.outcome] ?? e.outcome) : ""}
        </span>
        {s && (
          <span className="text-secondary" title={e.branchId}>
            步骤 {e.step} · 分支 {e.branchId.slice(-8)}
            {s.checkpoint.modelCallId &&
              e.kind !== "tool.requested" &&
              " · 调用 " + s.checkpoint.modelCallId.slice(-8)}
          </span>
        )}
      </>
    );
  }
  return (
    <section aria-label="事件序列" className="space-y-2">
      <h3 className="font-medium">事件序列 · 截至 #{through}</h3>
      {error || value?.gap ? (
        <div role="alert" className="rounded-lg bg-hover p-3 text-accent">
          {error || "事件序号有缺口。上方进度以已保存的检查点和调用记录为准。"}
          <button
            type="button"
            className={ghostButton}
            onClick={() => {
              reconcile();
              if (cursor) refresh();
            }}
          >
            重新核对
          </button>
        </div>
      ) : null}
      {!value && !error ? <output>读取中…</output> : null}
      {value && (
        <>
          <SettingsCard>
            <ol className="divide-y divide-line tabular-nums">
              {value.events.map((e, i) => {
                const expected = (value.events[i - 1]?.seq ?? after) + 1;
                return (
                  <li key={e.seq} className="px-3 py-2">
                    {expected < e.seq && (
                      <p className="mb-1 text-accent">
                        缺少 #{expected} 至 #{e.seq - 1}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="w-10 font-mono text-secondary">#{e.seq}</span>
                      <time className="text-secondary" dateTime={e.createdAt}>
                        {clock(e.createdAt)}
                      </time>
                      {describe(e)}
                    </div>
                  </li>
                );
              })}
            </ol>
            {cursor?.missing && <p className="p-3 text-accent">之前的事件页存在缺口。</p>}
            {value.gap && value.events.length < 64 && last < through && (
              <p className="p-3 text-accent">
                缺少 #{last + 1} 至 #{through}
              </p>
            )}
            {!through && <p className="p-3 text-secondary">尚无事件</p>}
          </SettingsCard>
          <div className="flex items-center gap-2">
            {after > 0 && (
              <button
                type="button"
                className={uiButton.secondary}
                onClick={() => setCursor(undefined)}
              >
                回到开头
              </button>
            )}
            {last < through && value.events.length === 64 && last > after && (
              <button
                type="button"
                className={uiButton.secondary}
                onClick={() =>
                  setCursor({ after: last, through, missing: !!cursor?.missing || value.gap })
                }
              >
                后续事件
              </button>
            )}
            {Math.max(view.lastSeq, value.lastSeq) > through && (
              <button
                type="button"
                className={uiButton.secondary}
                onClick={() => {
                  setCursor(undefined);
                  reconcile();
                }}
              >
                查看新事件
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function clock(iso: string) {
  const d = new Date(iso);
  return (
    d.toLocaleTimeString([], { hour12: false }) + "." + String(d.getMilliseconds()).padStart(3, "0")
  );
}

function interval(s: TaskStepView) {
  if (!s.startedAt || s.durationMs < 0) return null;
  const start = Date.parse(s.startedAt);
  return { start, end: start + s.durationMs };
}

function Wave({
  steps,
  open,
  inspect,
}: {
  steps: TaskStepView[];
  open: (id: string) => void;
  inspect: (id: string) => void;
}) {
  const times = steps.map(interval).filter((v) => v !== null);
  const start = Math.min(...times.map((v) => v.start));
  const end = Math.max(...times.map((v) => v.end));
  return (
    <>
      {times.length > 1 && end > start && (
        <div
          aria-label="同一波次的调用时段"
          className="grid gap-1 text-[11px] text-secondary tabular-nums"
        >
          {steps.map((s) => {
            const time = interval(s);
            if (!time) return null;
            return (
              <div
                key={s.checkpoint.stepId}
                className="grid grid-cols-[4.5rem_auto_5rem] items-center gap-2"
              >
                <span>步骤 {s.checkpoint.position}</span>
                <div className="relative h-2 overflow-hidden rounded-full bg-hover">
                  <span
                    className="absolute h-full min-w-px rounded-full bg-ink/60"
                    style={{
                      left: (100 * (time.start - start)) / (end - start) + "%",
                      width: (100 * s.durationMs) / (end - start) + "%",
                    }}
                  />
                </div>
                <span className="text-right">{s.durationMs} ms</span>
              </div>
            );
          })}
        </div>
      )}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-2">
        {steps.map((s) => {
          const c = s.checkpoint;
          const time = interval(s);
          return (
            <div
              className="min-w-0 space-y-2 rounded-xl border border-line p-3 wrap-anywhere"
              key={c.stepId}
            >
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="font-medium">步骤 {c.position}</span>
                <Badge tone={stepBadgeTone(c.state, !!c.artifactId)} dot>
                  {labels[c.state] ?? c.state}
                </Badge>
              </div>
              <p className="text-secondary">
                {s.needs.length ? "依赖步骤 " + s.needs.join("、") : s.wave ? "独立步骤" : "未调度"}
              </p>
              {s.modelId && (
                <p className="text-secondary">
                  {s.providerId} · {s.modelId}
                </p>
              )}
              {c.modelCallId && (
                <>
                  <div className="space-y-1 text-[11px] text-secondary tabular-nums">
                    <p>
                      {time ? clock(s.startedAt) + " · " + s.durationMs + " ms" : "调用时段未知"}
                    </p>
                    <p>
                      {s.estimated ? "估算 " : ""}
                      {s.inputTokens ?? "未知"} 入 / {s.outputTokens ?? "未知"} 出
                    </p>
                    <p>计入 {c.charged} Token</p>
                  </div>
                  <details className="text-[11px] text-secondary">
                    <summary className="cursor-pointer">调用 {c.modelCallId.slice(-8)}</summary>
                    <p>调用 ID · {c.modelCallId}</p>
                    <p>分支 ID · {c.branchId}</p>
                    <p>状态 · {labels[s.callStatus] ?? s.callStatus}</p>
                    {c.errorCode && <p>{c.errorCode}</p>}
                  </details>
                </>
              )}
              {c.artifactId && (
                <button type="button" className={ghostButton} onClick={() => open(c.artifactId)}>
                  查看结果
                </button>
              )}
              {c.state === "reused" && c.producerRunId && (
                <button
                  type="button"
                  className={ghostButton}
                  onClick={() => inspect(c.producerRunId)}
                >
                  来源记录
                </button>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

type Props = {
  id: string;
  header: TaskHeader;
  initialRun: string;
  revision: number;
  active: boolean;
  close: () => void;
  restored: (plan: TaskPlan) => void;
};

export function TaskRunDialog({
  id,
  header,
  initialRun,
  revision,
  active,
  close,
  restored,
}: Props) {
  const [run, setRun] = useState(initialRun);
  const [compare, setCompare] = useState(false);
  const [artifact, setArtifact] = useState("");
  const [restore, setRestore] = useState<TaskRestoreSource>();
  const task = header.taskId;
  const {
    value: inspection,
    error,
    refresh,
  } = useTaskRead(JSON.stringify([id, task, run]), (signal) =>
    taskClient.query("inspect", { conversationId: id, taskId: task, runId: run }, signal),
  );
  const view = inspection?.view;
  const last =
    header.attemptNo - (["queued", "running", "waiting_approval"].includes(header.status) ? 1 : 0);
  function inspect(next: string) {
    setRun(next);
    setCompare(false);
  }
  const waves = Array.from(new Set(view?.steps.map((s) => s.wave))).sort(
    (a, b) => (a || Infinity) - (b || Infinity),
  );
  return (
    <TaskDialog title={compare ? "对比执行" : "执行轨迹"} close={close}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto min-w-0 flex-1 text-sm font-medium wrap-anywhere">{header.goal}</h3>
        {last > 1 && (
          <button
            type="button"
            className={uiButton.secondary}
            onClick={() => setCompare((v) => !v)}
          >
            <Columns2 size={14} />
            {compare ? "返回轨迹" : "对比执行"}
          </button>
        )}
        {!compare && (
          <button type="button" className={uiButton.secondary} onClick={refresh}>
            <RotateCcw size={13} />
            刷新
          </button>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-accent">
          {error}
        </p>
      ) : compare && last > 1 ? (
        <TaskComparisonPanel id={id} task={task} last={last} inspect={inspect} />
      ) : !view ? (
        <output>正在核对执行记录…</output>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={uiButton.secondary}
              disabled={!view.previous}
              onClick={() => inspect(view.previous)}
            >
              上一次
            </button>
            <button
              type="button"
              className={uiButton.secondary}
              disabled={!view.next}
              onClick={() => inspect(view.next)}
            >
              下一次
            </button>
            <span className="mr-auto text-secondary" title={view.runId}>
              计划 v{view.planRevision} · 执行 {view.runId.slice(-8)}
            </span>
            {view.reportId && (
              <button
                type="button"
                className={uiButton.secondary}
                onClick={() => setArtifact(view.reportId)}
              >
                查看报告
              </button>
            )}
            {view.next && !active && (
              <button
                type="button"
                className={uiButton.secondary}
                onClick={() =>
                  setRestore({
                    latest: {
                      taskId: task,
                      conversationId: id,
                      sourceRunId: header.runId,
                      expectedRevision: revision,
                    },
                    historicalRunId: view.runId,
                  })
                }
              >
                恢复此版计划
              </button>
            )}
          </div>
          <AttemptSummary run={view} />
          {waves.map((n) => (
            <section key={n} className="space-y-2">
              <h3 className="font-medium text-secondary">
                {n ? "第 " + n + " 波" : "未调度的步骤"}
              </h3>
              <Wave
                steps={view.steps.filter((s) => s.wave === n)}
                open={setArtifact}
                inspect={inspect}
              />
            </section>
          ))}
          <EventList
            key={run}
            id={id}
            task={task}
            view={view}
            first={inspection.trace}
            reconcile={refresh}
          />
        </>
      )}
      {view && artifact && (
        <ArtifactReader id={id} task={task} artifact={artifact} close={() => setArtifact("")} />
      )}
      {view && restore && (
        <RestoreDialog source={restore} close={() => setRestore(undefined)} restored={restored} />
      )}
    </TaskDialog>
  );
}
