import { useEffect, useState } from "react";
import {
  Chat,
  type CallPage,
  type CallHeader,
  type ModelCall,
  type TaskPlan,
} from "../../mygo.gen";
import { BudgetSummary } from "./context-preview";

const kinds: Record<string, string> = {
  chat: "对话",
  compare: "模型对比",
  synthesis: "综合回答",
  plan_step: "计划步骤",
  answer: "主要回答",
  assistant: "辅助检查",
  route: "自动选模",
  summary: "摘要",
  plan: "任务整理",
  intent: "意图识别",
  tool_followup: "工具续调",
  delegation: "Bot 委派",
};
const statuses: Record<string, string> = {
  completed: "完成",
  running: "进行中",
  failed: "失败",
  cancelled: "已取消",
  timeout: "超时",
  interrupted: "中断",
  truncated: "截断",
};

export function ModelCalls({ id }: { id: string }) {
  const [page, setPage] = useState<CallPage | null>(null);
  const [before, setBefore] = useState("");
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    void Chat.modelCalls(id, before)
      .then((result) => {
        if (active)
          setPage((prev) =>
            before && prev
              ? { items: [...prev.items, ...result.items], next: result.next }
              : result,
          );
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [id, before, retry]);
  return (
    <div className="grid gap-2 text-xs">
      {page && (
        <p className="text-secondary">
          {page.items.length
            ? "按时间倒序展示当前会话各分支的请求。展开查看上下文快照。"
            : "这个会话还没有调用记录。"}
        </p>
      )}
      {page?.items.map((c) => (
        <CallRow key={c.id} id={id} header={c} />
      ))}
      {error ? (
        <button
          type="button"
          onClick={() => {
            setError(false);
            setRetry((n) => n + 1);
          }}
        >
          加载失败，重试
        </button>
      ) : !page || (!!before && before === page.next) ? (
        <p>加载中…</p>
      ) : page.next ? (
        <button
          type="button"
          className="rounded-lg border border-line p-2 hover:bg-hover"
          onClick={() => setBefore(page.next)}
        >
          加载更早的记录
        </button>
      ) : null}
    </div>
  );
}

function CallRow({ id, header: c }: { id: string; header: CallHeader }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details
      className="min-w-0 rounded-lg border border-line p-3"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="cursor-pointer wrap-anywhere">
        <span className="font-medium">
          {kinds[c.kind] ?? c.kind} · {c.modelId} · {statuses[c.status] ?? c.status}
        </span>
        <p className="mt-1 text-secondary">
          {new Date(c.createdAt).toLocaleString()} · {c.durationMs} ms ·{" "}
          {c.estimated ? "估算 " : ""}Token {c.inputTokens ?? "—"} 入 / {c.outputTokens ?? "—"} 出
        </p>
      </summary>
      {expanded && <CallDetail id={id} callId={c.id} />}
    </details>
  );
}

function CallDetail({ id, callId }: { id: string; callId: string }) {
  const [detail, setDetail] = useState<ModelCall | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void Chat.modelCallDetail(id, callId)
      .then((value) => {
        if (active) setDetail(value);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [id, callId]);
  if (!detail) return <p>{failed ? "无法读取快照，请收起后重试。" : "读取快照中…"}</p>;
  const c = detail;
  const s = c.snapshot;
  return (
    <div className="mt-3 grid gap-1.5 border-t border-line pt-2 wrap-anywhere">
      <strong>上下文快照</strong>
      <p>
        原文 {s.messageIds?.length ?? 0} 条 · 摘要 {s.summaryCount} 条 · 省略 {s.omitted} 条
      </p>
      <p>
        输入估算 {s.estimatedInput} · 输出上限 {s.maxOutput} · 窗口 {s.window}
      </p>
      <p>
        记忆 {s.memoryIds?.length ?? 0} 条 · 附件 {s.attachmentIds?.length ?? 0} 个 · 工具结果{" "}
        {s.toolResults} 条
      </p>
      <BudgetSummary value={s} />
      {s.planRevision > 0 && (
        <SavedPlan id={id} anchor={s.planAnchor ?? ""} revision={s.planRevision} />
      )}
      {Object.entries({
        服务: c.providerId,
        请求: c.id,
        运行: c.runId,
        本次输出: c.messageId,
        输出片段: c.partCount
          ? [c.firstPart + 1, c.firstPart + c.partCount].join(" – ")
          : undefined,
        运行回复: c.finalMessageId,
        本次提议工具: c.proposedToolIds?.join("、"),
        平台请求: c.providerRequestId,
        平台消息: c.providerMessageId,
        平台会话: c.providerConversationId,
        模型配置: s.capabilityRevision,
        技能: s.skillName,
        技能版本: s.skillVersion,
        工具调用: s.toolCallIds?.join("、"),
        Bot版本: s.botRevision || undefined,
        计划版本: s.planRevision || undefined,
        计划起点: s.planAnchor,
        原文消息: s.messageIds?.join("、"),
        摘要末条: s.summaryEndId,
        记忆: s.memoryIds?.join("、"),
        附件: s.attachmentIds?.join("、"),
        可用工具: s.tools?.join("、"),
        错误: c.errorCode,
      }).map(([label, value]) =>
        value ? (
          <p key={label}>
            <span className="text-secondary">{label} </span>
            {value}
          </p>
        ) : null,
      )}
    </div>
  );
}

function SavedPlan({ id, anchor, revision }: { id: string; anchor: string; revision: number }) {
  const [plan, setPlan] = useState<TaskPlan | null>(null);
  const [missing, setMissing] = useState(false);
  if (missing) return <span>该计划版本不可用</span>;
  if (!plan)
    return (
      <button
        type="button"
        className="justify-self-start text-accent"
        onClick={() =>
          void Chat.planVersion(id, anchor, revision)
            .then(setPlan)
            .catch(() => setMissing(true))
        }
      >
        查看当时的计划 · 版本 {revision}
      </button>
    );
  return (
    <section className="rounded-lg bg-canvas p-2">
      <strong>保存的完整计划 · {plan.goal || "已清空"}</strong>
      {plan.steps.map((step, i) => (
        <p key={step.id ?? i}>
          {step.done ? "已完成" : step.inProgress ? "进行中" : "待办"} · {step.text}
        </p>
      ))}
    </section>
  );
}
