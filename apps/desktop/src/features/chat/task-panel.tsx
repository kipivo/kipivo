import { useEffect, useState } from "react";
import { useLatestRead } from "../../lib/useLatestRead";
import { readOnMount } from "../../lib/read-on-mount";
import { Activity, RotateCcw, Layers, ListChecks, Plus, Trash2 } from "@kipivo/ui/icons";
import {
  Bots,
  type BotMemory,
  type MemoryCandidate,
  type TaskPlan,
  type TaskState,
} from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";
import { removeStep } from "./plan-dependencies";
import { ParallelDialog, type WorkProps } from "./parallel-dialog";
import {
  taskClient,
  planVersion as readPlanVersion,
  type SubmitTaskAttempt,
} from "../tasks/bridge";
import { TaskHistory } from "./task-history";
import { ModelCalls } from "./model-calls";
import { SettingsDialog } from "../settings/settings-dialog";

type Props = WorkProps & {
  id: string;
  botId: string;
  revision: number;
  planVersion: number;
  active: boolean;
  model?: { providerId: string; modelId: string };
  changed: () => void;
};

const secondary =
  "rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-hover disabled:opacity-50";
const primary = "rounded-lg bg-ink px-3 py-1.5 text-xs font-medium text-canvas disabled:opacity-50";

export function TaskPanel(
  props: Props & {
    cursor: number;
    jump: (id: string) => void;
    submitAttempt: SubmitTaskAttempt;
  },
) {
  const [history, setHistory] = useState(false);
  const { id, revision, active, planVersion } = props;
  const [loaded, setLoaded] = useState<{
    revision: number;
    planVersion: number;
    state?: TaskState;
  }>();
  const state = !active && loaded?.revision === revision ? loaded.state : undefined;
  const error = !active && loaded?.revision === revision && !loaded.state;
  useEffect(() => {
    if (active) return;
    return readOnMount(
      (signal) => taskClient.query("state", { conversationId: id, revision }, signal),
      (value) => setLoaded({ revision, planVersion, state: value?.plan ? value : undefined }),
      () => setLoaded({ revision, planVersion }),
    );
  }, [id, revision, active, planVersion]);
  return (
    <>
      <TaskControls
        {...props}
        key={JSON.stringify([props.revision, props.active, props.model])}
        history={() => setHistory(true)}
        state={state}
        error={error}
        update={(value) => setLoaded({ revision, planVersion, state: value })}
      />
      {history && (
        <TaskHistory
          {...props}
          currentPlan={loaded?.planVersion === planVersion ? state?.plan : undefined}
          close={() => setHistory(false)}
        />
      )}
    </>
  );
}

function TaskControls(
  props: Props & {
    history: () => void;
    state?: TaskState;
    error: boolean;
    update: (value: TaskState) => void;
  },
) {
  const { id, active, state, error } = props;
  const [panel, setPanel] = useState<"task" | "calls" | "work" | null>(null);
  const plan = state?.plan;
  const total = plan?.steps.length ?? 0;
  const done = plan?.steps.filter((s) => s.done).length ?? 0;
  const notes = state?.candidates.length ?? 0;
  const close = () => setPanel(null);
  return (
    <>
      <div className="flex min-w-0 items-center gap-3 border-b border-line px-4 py-1.5 text-xs text-secondary">
        <button
          type="button"
          aria-label="目标与计划"
          onClick={() => setPanel("task")}
          disabled={active}
          className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-ink disabled:opacity-60"
        >
          <ListChecks size={15} className="shrink-0" />
          <span className="truncate">{plan?.goal || "目标与计划"}</span>
          {total > 0 && (
            <span className="shrink-0 tabular-nums">
              {done === total ? "已完成" : `${done} / ${total}`}
            </span>
          )}
          {notes > 0 && (
            <span className="shrink-0 rounded-full bg-hover px-2 py-0.5 text-accent">
              {notes} 条待确认记忆
            </span>
          )}
        </button>
        {props.model && (
          <button
            type="button"
            disabled={active}
            onClick={() => setPanel("work")}
            className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-hover hover:text-ink disabled:opacity-50"
          >
            <Layers size={14} />
            并行任务
          </button>
        )}
        <button
          type="button"
          className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-hover hover:text-ink"
          onClick={props.history}
        >
          <RotateCcw size={14} />
          执行记录
        </button>
        <button
          type="button"
          className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-hover hover:text-ink"
          onClick={() => setPanel("calls")}
        >
          <Activity size={14} />
          调用记录
        </button>
      </div>
      {panel === "task" && (
        <SettingsDialog title="目标与计划" close={close}>
          {state ? (
            <TaskEditor {...props} state={state} update={props.update} />
          ) : (
            <p className="text-sm">{error ? "无法读取任务，请重新打开会话。" : "正在读取任务…"}</p>
          )}
        </SettingsDialog>
      )}
      {panel === "work" && props.model && (
        <ParallelDialog {...props} primary={props.model} plan={plan} close={close} />
      )}
      {panel === "calls" && (
        <SettingsDialog title="模型调用记录" close={close} wide>
          <ModelCalls id={id} />
        </SettingsDialog>
      )}
    </>
  );
}

function TaskEditor({
  id,
  botId,
  revision,
  model,
  changed,
  state,
  update,
}: Props & { state: TaskState; update: (state: TaskState) => void }) {
  const [draft, setDraft] = useState<TaskPlan>(state.plan);
  const [previous, setPrevious] = useState<TaskPlan | null>(null);
  const [memories, setMemories] = useState<BotMemory[]>([]);
  const [replacements, setReplacements] = useState<Record<string, string>>({});
  const [memoryError, setMemoryError] = useState(false);
  useEffect(() => {
    if (!state.candidates.length) return;
    return readOnMount(
      () => Bots.listMemories(botId),
      (rows) => {
        setMemories(rows ?? []);
        setMemoryError(false);
      },
      () => setMemoryError(true),
    );
  }, [botId, state.candidates]);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  function change(next: TaskPlan) {
    setDraft(next);
    setNotice("");
  }
  async function perform(action: () => Promise<void>) {
    setPending(true);
    setNotice("");
    try {
      await action();
    } catch (error) {
      setNotice(formatAppError(error, "操作未完成，请检查模型配置或重新打开会话后再试。"));
    } finally {
      setPending(false);
    }
  }
  const suggestion = useLatestRead();
  async function suggest() {
    if (!model) return;
    const signal = suggestion.start();
    const result = await taskClient.invoke(
      "plan.suggest",
      {
        conversationId: id,
        revision,
        providerId: model.providerId,
        modelId: model.modelId,
      },
      signal,
    );
    if (signal.aborted) return;
    const candidates = new Map(state.candidates.map((c) => [c.messageId, c]));
    for (const c of result.candidates)
      if (!candidates.has(c.messageId)) candidates.set(c.messageId, c);
    update({ ...state, candidates: [...candidates.values()] });
    setDraft(result.plan);
    setNotice("已生成草稿。核对后保存，长期记忆需单独确认。");
  }
  async function save() {
    const plan = await taskClient.invoke("plan.save", {
      conversationId: id,
      revision,
      plan: draft,
    });
    setPrevious(null);
    setDraft(plan);
    update({ ...state, plan });
    changed();
    setNotice(plan.goal ? "已保存，后续对话会使用这份计划。" : "已清除当前分支的计划。");
  }
  async function review(note: MemoryCandidate, accept: boolean) {
    const replacesId = accept ? replacements[note.messageId] : undefined;
    await taskClient.invoke("memory.review", {
      conversationId: id,
      revision,
      candidate: { ...note, replacesId },
      accept,
    });
    setReplacements({});
    update({
      ...state,
      candidates: state.candidates.filter((c) => c.messageId !== note.messageId),
    });
    if (accept) changed();
    setNotice(
      replacesId
        ? "已替换旧记忆，后续只使用新内容。"
        : accept
          ? "已保存到当前 Bot 的长期记忆。"
          : "已忽略这条建议。",
    );
  }
  const shown = previous ?? state.plan;
  async function loadPrevious() {
    if (!shown.parentRevision) return;
    setPrevious(await readPlanVersion(id, shown.parentAnchor ?? "", shown.parentRevision));
  }
  function restore(plan: TaskPlan) {
    const ids = new Set(state.plan.steps.map((step) => step.id));
    change({
      ...state.plan,
      goal: plan.goal,
      steps: plan.steps.map((step) =>
        ids.has(step.id) ? step : { text: step.text, done: step.done, inProgress: step.inProgress },
      ),
    });
    setPrevious(null);
    setNotice("已载入历史版本，请核对后保存为新版本。");
  }
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.plan);
  const valid =
    (draft.goal.trim() || draft.steps.length === 0) && draft.steps.every((s) => s.text.trim());
  return (
    <fieldset disabled={pending} className="grid min-w-0 gap-3 text-sm">
      <p className="text-xs text-secondary">
        计划随当前分支保存，可在后续对话中继续。进度由你确认，不会自动执行操作。
      </p>
      {state.plan.revision > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-secondary">
          当前版本 {state.plan.revision}
          {!!shown.parentRevision && (
            <button type="button" className={secondary} onClick={() => void perform(loadPrevious)}>
              查看上一版
            </button>
          )}
          {previous && (
            <button type="button" className={secondary} onClick={() => setPrevious(null)}>
              返回当前版本
            </button>
          )}
        </div>
      )}
      {previous && (
        <section className="grid gap-2 rounded-lg bg-canvas p-3 text-xs wrap-anywhere">
          <strong>
            版本 {previous.revision} · {previous.goal || "已清空"}
          </strong>
          {previous.steps.map((step, i) => (
            <p key={step.id ?? i}>
              {step.done ? "已完成" : step.inProgress ? "进行中" : "待办"} · {step.text}
            </p>
          ))}
          <button
            type="button"
            disabled={dirty}
            className={secondary}
            onClick={() => restore(previous)}
          >
            载入为草稿
          </button>
        </section>
      )}
      <label className="grid gap-1 font-medium">
        目标
        <textarea
          rows={2}
          maxLength={500}
          placeholder="这段对话要完成什么？"
          value={draft.goal}
          onChange={(e) => change({ ...draft, goal: e.target.value })}
          className="w-full resize-y rounded-lg border border-line bg-canvas p-2 font-normal"
        />
      </label>
      <div className="flex items-center justify-between">
        <strong className="font-medium">计划步骤</strong>
        <button
          type="button"
          className="flex items-center gap-1 text-xs text-secondary hover:text-ink"
          disabled={draft.steps.length >= 16}
          onClick={() => change({ ...draft, steps: [...draft.steps, { text: "", done: false }] })}
        >
          <Plus size={14} />
          添加步骤
        </button>
      </div>
      {draft.steps.map((step, i) => (
        <div key={step.id ?? i} className="space-y-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-xs text-secondary">{i + 1}</span>
            <input
              type="checkbox"
              aria-label={"完成步骤 " + (i + 1)}
              checked={step.done}
              onChange={() =>
                change({
                  ...draft,
                  steps: draft.steps.map((s, j) =>
                    i === j ? { ...s, done: !s.done, inProgress: undefined } : s,
                  ),
                })
              }
            />
            <input
              aria-label={"步骤 " + (i + 1)}
              maxLength={160}
              className={
                "min-w-0 flex-1 rounded-lg border border-line bg-canvas p-2 " +
                (step.done ? "text-secondary line-through" : "")
              }
              value={step.text}
              onChange={(e) =>
                change({
                  ...draft,
                  steps: draft.steps.map((s, j) => (i === j ? { ...s, text: e.target.value } : s)),
                })
              }
            />
            {!step.done && (
              <button
                type="button"
                aria-label={"当前步骤 " + (i + 1)}
                aria-pressed={!!step.inProgress}
                className="shrink-0 rounded-md px-2 py-1 text-xs text-secondary hover:bg-hover aria-pressed:bg-hover aria-pressed:text-accent"
                onClick={() =>
                  change({
                    ...draft,
                    steps: draft.steps.map((s, j) => ({
                      ...s,
                      inProgress: i === j && !step.inProgress ? true : undefined,
                    })),
                  })
                }
              >
                {step.inProgress ? "进行中" : "设为当前"}
              </button>
            )}
            <button
              type="button"
              className="p-1 text-secondary hover:text-ink"
              aria-label={"删除步骤 " + (i + 1)}
              onClick={() => change({ ...draft, steps: removeStep(draft.steps, i) })}
            >
              <Trash2 size={14} />
            </button>
          </div>
          {i > 0 && (
            <details className="pl-5 text-xs text-secondary">
              <summary className="cursor-pointer">
                {step.dependsOn?.length
                  ? "依赖步骤 " + step.dependsOn.join("、")
                  : "独立执行 · 设置依赖"}
              </summary>
              <div className="grid gap-1.5 py-2">
                {draft.steps.slice(0, i).map((prior, k) => (
                  <label key={prior.id ?? k} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`步骤 ${i + 1} 依赖步骤 ${k + 1}`}
                      checked={!!step.dependsOn?.includes(k + 1)}
                      onChange={(e) => {
                        const deps = new Set(step.dependsOn);
                        if (e.target.checked) deps.add(k + 1);
                        else deps.delete(k + 1);
                        change({
                          ...draft,
                          steps: draft.steps.map((s, j) =>
                            j === i
                              ? { ...s, dependsOn: Array.from(deps).sort((a, b) => a - b) }
                              : s,
                          ),
                        });
                      }}
                    />
                    {k + 1}. {prior.text}
                  </label>
                ))}
              </div>
            </details>
          )}
        </div>
      ))}
      {model && (
        <p className="text-xs text-secondary">
          模型整理会将已保存的计划和最近最多 12 轮对话摘录发送给 {model.modelId}，可能产生费用。
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {model && (
          <button
            type="button"
            disabled={dirty}
            className={secondary}
            onClick={() => void perform(suggest)}
          >
            用模型整理
          </button>
        )}
        {dirty ? (
          <button type="button" className={secondary} onClick={() => change(state.plan)}>
            撤销修改
          </button>
        ) : (
          draft.goal && (
            <button
              type="button"
              className={secondary}
              onClick={() => change({ ...draft, goal: "", steps: [] })}
            >
              清空计划
            </button>
          )
        )}
        <button
          type="button"
          className={primary + " ml-auto"}
          disabled={!valid || !dirty}
          onClick={() => void perform(save)}
        >
          保存计划
        </button>
      </div>
      <output className="text-xs text-secondary">
        {pending ? "处理中…" : notice || (dirty ? "修改尚未保存" : "")}
      </output>
      <section className="grid gap-2 border-t border-line pt-3">
        <strong className="font-medium">长期记忆</strong>
        <p className="text-xs text-secondary">
          仅在确认后用于当前 Bot 的其他对话。可替换已有记忆，也可在 Bot 设置中更正或删除。
        </p>
        {state.candidates.length === 0 && (
          <p className="text-xs text-secondary">
            暂无建议。用「请记住」开头的消息可在对话完成后提取记忆。
          </p>
        )}
        {memoryError && (
          <p className="text-xs text-secondary">无法读取已有记忆，请重新打开后再选择替换。</p>
        )}
        {state.candidates.map((note) => (
          <div key={note.messageId} className="grid gap-2 rounded-lg bg-canvas p-3">
            <p className="whitespace-pre-wrap wrap-anywhere">{note.content}</p>
            {memories.length > 0 && (
              <select
                className="w-full min-w-0 rounded-lg border border-line bg-surface p-2 text-xs"
                aria-label="记忆保存方式"
                value={replacements[note.messageId] ?? ""}
                onChange={(e) =>
                  setReplacements({ ...replacements, [note.messageId]: e.target.value })
                }
              >
                <option value="">另存为新记忆</option>
                {memories.map((m) => (
                  <option key={m.id} value={m.id}>
                    替换 · {m.content}
                  </option>
                ))}
              </select>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className={secondary}
                onClick={() => void perform(() => review(note, false))}
              >
                忽略
              </button>
              <button
                type="button"
                className={primary}
                onClick={() => void perform(() => review(note, true))}
              >
                {replacements[note.messageId] ? "确认替换" : "记入长期记忆"}
              </button>
            </div>
          </div>
        ))}
      </section>
    </fieldset>
  );
}
