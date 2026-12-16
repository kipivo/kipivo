import { useState } from "react";
import { Badge, SettingsCard, uiButton, uiField } from "@kipivo/ui";
import { Activity, RotateCcw } from "@kipivo/ui/icons";
import type {
  BotView,
  ResumeTaskInput,
  TaskResumeSource,
  WorkspaceTask,
  WorkspaceTaskQuery,
} from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";
import { taskClient } from "./bridge";
import { useTaskRead } from "./useTaskRead";
import { TaskResumeDialog } from "./task-resume-dialog";
import { TaskRunDialog } from "./task-run-dialog";
import { TaskDialog, ArtifactReader, labels, ghostButton } from "./task-presentation";

type Mode = "resume" | "replay";
type Props = {
  bots: BotView[];
  selectedId?: string;
  close: () => void;
  resume: (input: ResumeTaskInput, mode: Mode) => Promise<void>;
  openSource: (id: string, message: string) => Promise<boolean>;
  changed: () => void;
};

const groups = [
  ["review", "待处理"],
  ["active", "进行中"],
  ["finished", "已完成"],
] as const;
const initial: WorkspaceTaskQuery = {
  state: "",
  botId: "",
  conversationId: "",
  from: "",
  until: "",
  before: "",
  limit: 20,
};

function boundary(value: string, end = false) {
  if (!value) return "";
  const day = new Date(value + "T00:00:00");
  if (end) day.setDate(day.getDate() + 1);
  return Number.isNaN(day.getTime()) ? "" : day.toISOString();
}

export function TaskCenter({ bots, selectedId, close, openSource, resume, changed }: Props) {
  const [filter, setFilter] = useState(initial);
  const [pages, setPages] = useState<string[]>([""]);
  const [conversation, setConversation] = useState("");
  const [dialog, setDialog] = useState<{ id: string; view: "report" | "trace" }>();
  const [review, setReview] = useState<{ source: TaskResumeSource; mode: Mode }>();
  const [stop, setStop] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const query = {
    ...filter,
    before: pages.at(-1) ?? "",
    from: boundary(filter.from),
    until: boundary(filter.until, true),
  };
  const {
    value: page,
    refresh,
    error,
  } = useTaskRead(JSON.stringify(query), () => taskClient.listWorkspaceTasks(query));
  const selected = page?.items.find((v) => v.task.taskId === dialog?.id);
  function apply(patch: Partial<WorkspaceTaskQuery>) {
    setFilter({ ...filter, ...patch });
    setPages([""]);
    setDialog(undefined);
    setFailure("");
    setNotice("");
    setStop("");
  }
  function preview(row: WorkspaceTask, mode: Mode) {
    setReview({
      source: {
        conversationId: row.conversationId,
        taskId: row.task.taskId,
        sourceRunId: row.task.runId,
        expectedRevision: row.selectionRevision,
      },
      mode,
    });
  }
  async function act(row: WorkspaceTask, action: "source" | "stop") {
    if (busy) return;
    setBusy(true);
    setFailure("");
    setNotice("");
    try {
      const { task, conversationId: id } = row;
      if (action === "stop") {
        await taskClient.cancelWorkspaceTask(id, task.taskId, task.runId);
        setStop("");
        setNotice("已请求停止第 " + task.attemptNo + " 次执行。");
      } else {
        const detail = await taskClient.getTask(id, task.taskId, task.runId);
        if (!(await openSource(id, detail.reportMessageId || task.inputMessageId)))
          setFailure("无法打开来源对话。");
      }
    } catch (e) {
      setFailure(formatAppError(e, "任务已变更，请刷新后重试。"));
    } finally {
      setBusy(false);
      refresh();
    }
  }
  return (
    <TaskDialog title="任务中心" close={close}>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className={uiField + " max-w-44"}
          aria-label="筛选 Bot"
          value={filter.botId}
          onChange={(e) => apply({ botId: e.target.value, conversationId: "" })}
        >
          <option value="">全部 Bot</option>
          {bots.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        <select
          className={uiField}
          aria-label="筛选任务状态"
          value={filter.state}
          onChange={(e) => apply({ state: e.target.value })}
        >
          <option value="">全部状态</option>
          {groups.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <select
          className={uiField + " max-w-40 truncate"}
          aria-label="筛选来源对话"
          value={filter.conversationId}
          onChange={(e) => apply({ conversationId: e.target.value, botId: "" })}
        >
          <option value="">全部对话</option>
          {selectedId && <option value={selectedId}>当前对话</option>}
          {filter.conversationId && filter.conversationId !== selectedId && (
            <option value={filter.conversationId}>{conversation || "指定对话"}</option>
          )}
        </select>
        <div className="flex min-w-0 items-center gap-1 text-secondary">
          <input
            aria-label="开始日期"
            type="date"
            className={uiField + " w-32"}
            value={filter.from}
            max={filter.until}
            onChange={(e) => apply({ from: e.target.value })}
          />
          至
          <input
            aria-label="结束日期"
            type="date"
            className={uiField + " w-32"}
            value={filter.until}
            min={filter.from}
            onChange={(e) => apply({ until: e.target.value })}
          />
        </div>
        <button
          type="button"
          className={uiButton.secondary + " ml-auto"}
          aria-label="刷新任务"
          onClick={refresh}
        >
          <RotateCcw size={13} />
          刷新
        </button>
      </div>
      {(failure || error) && (
        <p role="alert" className="text-accent">
          {failure || error}
        </p>
      )}
      {notice && <output className="text-secondary">{notice}</output>}
      {!page && !error && <output>正在读取任务…</output>}
      {page && !page.items.length && (
        <div className="space-y-3 py-10 text-center">
          <p className="text-sm font-medium">这里还没有符合条件的计划任务</p>
          <p className="text-secondary">
            在对话中执行并行计划后，可在这里查看进度和结果。定时任务仍在「定时」中管理。
          </p>
          {filter !== initial && (
            <button
              type="button"
              className={uiButton.secondary}
              onClick={() => {
                setFilter(initial);
                setPages([""]);
              }}
            >
              清除筛选
            </button>
          )}
        </div>
      )}
      {page &&
        groups.map(([state, title]) => {
          const rows = page.items.filter((row) => row.state === state);
          if (!rows.length) return null;
          return (
            <section key={state} aria-label={title} className="space-y-2">
              <h3 className="font-medium text-secondary">
                {title} · {rows.length}
              </h3>
              <SettingsCard>
                <ul className="divide-y divide-line">
                  {rows.map((row) => {
                    const { task: h } = row;
                    const active = state === "active";
                    return (
                      <li key={h.taskId} className="space-y-2 px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            className="min-w-0 flex-1 text-left text-sm font-medium wrap-anywhere hover:underline"
                            onClick={() => setDialog({ id: h.taskId, view: "trace" })}
                          >
                            {h.goal || "未命名计划"}
                          </button>
                          <Badge
                            tone={active ? "warning" : state === "finished" ? "success" : "neutral"}
                            dot
                            live={active}
                          >
                            {h.status === "completed" && state === "review"
                              ? "待补全"
                              : (labels[h.status] ?? h.status)}
                          </Badge>
                          {h.uncertain > 0 && (
                            <Badge tone="danger">{h.uncertain} 次请求结果未知</Badge>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-secondary">
                          <span className="max-w-36 truncate">{row.botName}</span>·
                          <button
                            type="button"
                            className="max-w-48 truncate hover:underline"
                            title="仅查看此对话的任务"
                            onClick={() => {
                              setConversation(row.title);
                              apply({ conversationId: row.conversationId });
                            }}
                          >
                            {row.title || "未命名对话"}
                          </button>
                          ·
                          <time dateTime={row.createdAt}>
                            {new Date(row.createdAt).toLocaleString("zh-CN", {
                              dateStyle: "medium",
                              timeStyle: "short",
                            })}
                          </time>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-secondary tabular-nums">
                            <span>
                              第 {h.attemptNo} 次 · {labels[row.kind]}
                            </span>
                            <progress
                              className="h-1.5 w-16 appearance-none overflow-hidden rounded-full bg-hover [&::-webkit-progress-bar]:bg-hover [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-ink/70"
                              aria-label="已保存步骤"
                              max={Math.max(1, h.total)}
                              value={h.saved}
                            />
                            <span>
                              {h.saved}/{h.total} 步
                            </span>
                            <span>
                              累计 {row.spent.toLocaleString()}
                              {row.tokenLimit ? " / " + row.tokenLimit.toLocaleString() : ""} Token
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            <button
                              type="button"
                              className={ghostButton}
                              disabled={busy}
                              onClick={() => void act(row, "source")}
                            >
                              打开来源
                            </button>
                            {h.reportId && (
                              <button
                                type="button"
                                className={ghostButton}
                                onClick={() => setDialog({ id: h.taskId, view: "report" })}
                              >
                                查看报告
                              </button>
                            )}
                            <button
                              type="button"
                              className={uiButton.secondary}
                              onClick={() => setDialog({ id: h.taskId, view: "trace" })}
                            >
                              <Activity size={13} />
                              查看轨迹
                            </button>
                            {active ? (
                              <button
                                type="button"
                                className={uiButton.danger}
                                disabled={busy}
                                onClick={() => setStop(h.runId)}
                              >
                                停止
                              </button>
                            ) : (
                              <>
                                {state === "review" && (
                                  <button
                                    type="button"
                                    className={uiButton.primary}
                                    onClick={() => preview(row, "resume")}
                                  >
                                    预览续跑
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={uiButton.secondary}
                                  onClick={() => preview(row, "replay")}
                                >
                                  预览重放
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                        {active && stop === h.runId && (
                          <div className="flex flex-wrap items-center justify-end gap-2 rounded-lg bg-canvas p-2">
                            停止第 {h.attemptNo} 次执行？已保存的步骤会保留。
                            <button
                              type="button"
                              className={ghostButton}
                              onClick={() => setStop("")}
                            >
                              返回
                            </button>
                            <button
                              type="button"
                              className={uiButton.danger}
                              disabled={busy}
                              onClick={() => void act(row, "stop")}
                            >
                              确认停止
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </SettingsCard>
            </section>
          );
        })}
      {(pages.length > 1 || page?.next) && (
        <div className="flex items-center justify-between">
          <button
            type="button"
            className={uiButton.secondary}
            disabled={pages.length === 1}
            onClick={() => setPages((prev) => prev.slice(0, -1))}
          >
            较新
          </button>
          第 {pages.length} 页
          <button
            type="button"
            className={uiButton.secondary}
            disabled={!page?.next}
            onClick={() => {
              if (page?.next) setPages((prev) => [...prev, page.next]);
            }}
          >
            更早
          </button>
        </div>
      )}
      {selected && dialog?.view === "report" && selected.task.reportId && (
        <ArtifactReader
          key={selected.task.reportId}
          id={selected.conversationId}
          task={selected.task.taskId}
          artifact={selected.task.reportId}
          close={() => setDialog(undefined)}
        />
      )}
      {selected && dialog?.view === "trace" && (
        <TaskRunDialog
          id={selected.conversationId}
          header={selected.task}
          initialRun={selected.task.runId}
          revision={selected.selectionRevision}
          active={selected.state === "active"}
          close={() => setDialog(undefined)}
          restored={() => {
            changed();
            refresh();
            setDialog(undefined);
            setNotice("已恢复为新修订。确认重放后才会执行。");
          }}
        />
      )}
      {review && (
        <TaskResumeDialog
          mode={review.mode}
          source={review.source}
          close={() => {
            setReview(undefined);
            refresh();
          }}
          resume={async (input) => {
            await resume(input, review.mode);
            setReview((current) => (current === review ? undefined : current));
            refresh();
          }}
        />
      )}
    </TaskDialog>
  );
}
