import { useEffect, useState } from "react";
import { readOnMount } from "../../lib/read-on-mount";
import { ChevronDown } from "@kipivo/ui/icons";
import { type CallHeader, type CallPage, type ModelCall, type TaskPlan } from "../../mygo.gen";
import { chatClient } from "./bridge";
import { planVersion } from "../tasks/bridge";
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
  schedule_intent: "消息意图与定时草案",
  schedule_preview: "定时草案提取",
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

function statusDot(status: string) {
  switch (status) {
    case "completed":
      return "bg-emerald-500";
    case "running":
    case "truncated":
      return "bg-amber-500";
    case "failed":
    case "timeout":
    case "interrupted":
      return "bg-accent";
    default:
      return "bg-secondary/60";
  }
}

export function ModelCalls({ id }: { id: string }) {
  const [page, setPage] = useState<CallPage | null>(null);
  const [before, setBefore] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    return readOnMount(
      (signal) => chatClient.query("model.calls", { conversationId: id, before }, signal),
      (result) => {
        setPage((prev) =>
          before && prev ? { items: [...prev.items, ...result.items], next: result.next } : result,
        );
        setError(false);
        setLoading(false);
      },
      () => {
        setError(true);
        setLoading(false);
      },
    );
  }, [id, before, retry]);

  return (
    <div className="space-y-3 text-xs">
      {page && (
        <p className="text-secondary">
          {page.items.length
            ? "按时间倒序展示当前会话各分支的模型请求，点击可展开上下文快照。"
            : "这个会话还没有调用记录。"}
        </p>
      )}
      {page && page.items.length > 0 && (
        <div className="divide-y divide-line rounded-xl border border-line bg-surface">
          {page.items.map((c) => (
            <CallRow key={c.id} id={id} header={c} />
          ))}
        </div>
      )}
      {error ? (
        <div className="flex items-center justify-between rounded-xl border border-line bg-canvas px-3.5 py-2.5">
          <span className="text-accent">加载调用记录失败</span>
          <button
            type="button"
            className="rounded-lg border border-line bg-surface px-3 py-1 font-medium text-ink hover:bg-hover"
            onClick={() => {
              setError(false);
              setLoading(true);
              setRetry((n) => n + 1);
            }}
          >
            重试
          </button>
        </div>
      ) : loading ? (
        <p className="py-2 text-center text-secondary">加载中…</p>
      ) : page?.next ? (
        <button
          type="button"
          className="w-full rounded-xl border border-line bg-surface py-2 font-medium text-ink transition-colors hover:bg-hover"
          onClick={() => {
            setLoading(true);
            setBefore(page.next);
          }}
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
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-hover/60"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${statusDot(c.status)}`}
            />
            <span className="truncate font-medium text-ink">
              {kinds[c.kind] ?? c.kind} · {c.modelId} · {statuses[c.status] ?? c.status}
            </span>
          </div>
          <p className="text-[11px] text-secondary tabular-nums">
            {new Date(c.createdAt).toLocaleString()} · {c.durationMs} ms ·{" "}
            {c.estimated ? "估算 " : ""}Token {c.inputTokens ?? "—"} 入 / {c.outputTokens ?? "—"} 出
          </p>
        </div>
        <ChevronDown
          size={15}
          className={`mt-0.5 shrink-0 text-secondary transition-transform ${expanded ? "rotate-180" : ""}`}
        />
      </button>
      {expanded && (
        <div className="border-t border-line bg-canvas/70 px-4 py-3">
          <CallDetail id={id} callId={c.id} />
        </div>
      )}
    </div>
  );
}

export function CallDetail({ id, callId }: { id: string; callId: string }) {
  const [detail, setDetail] = useState<ModelCall | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    return readOnMount(
      (signal) => chatClient.query("model.call", { conversationId: id, callId }, signal),
      setDetail,
      () => setFailed(true),
    );
  }, [id, callId]);

  if (!detail) {
    return (
      <p className="text-secondary">{failed ? "无法读取快照，请收起后重试。" : "读取快照中…"}</p>
    );
  }

  const c = detail;
  const s = c.snapshot;
  const metaRows = Object.entries({
    服务: c.providerId,
    请求: c.id,
    运行: c.runId,
    本次输出: c.messageId,
    输出片段: c.partCount ? [c.firstPart + 1, c.firstPart + c.partCount].join(" – ") : undefined,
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
  }).filter(([, value]) => Boolean(value));

  return (
    <div className="space-y-3 wrap-anywhere">
      <div className="grid gap-1.5 rounded-lg border border-line bg-surface p-3 text-[11px]">
        <p className="font-medium text-ink">上下文快照</p>
        <p className="text-secondary tabular-nums">
          原文 {s.messageIds?.length ?? 0} 条 · 摘要 {s.summaryCount} 条 · 省略 {s.omitted} 条
        </p>
        <p className="text-secondary tabular-nums">
          输入估算 {s.estimatedInput} · 输出上限 {s.maxOutput || "自动（由服务决定）"} · 窗口{" "}
          {s.window}
        </p>
        <p className="text-secondary tabular-nums">
          记忆 {s.memoryIds?.length ?? 0} 条 · 附件 {s.attachmentIds?.length ?? 0} 个 · 工具结果{" "}
          {s.toolResults} 条
        </p>
        <BudgetSummary value={s} />
      </div>

      {s.planRevision > 0 && (
        <SavedPlan id={id} anchor={s.planAnchor ?? ""} revision={s.planRevision} />
      )}

      {metaRows.length > 0 && (
        <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-2">
          {metaRows.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-secondary">{label}</dt>
              <dd className="font-mono text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function SavedPlan({ id, anchor, revision }: { id: string; anchor: string; revision: number }) {
  const [plan, setPlan] = useState<TaskPlan | null>(null);
  const [missing, setMissing] = useState(false);

  if (missing) return <span className="text-[11px] text-secondary">该计划版本不可用</span>;
  if (!plan) {
    return (
      <button
        type="button"
        className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-hover"
        onClick={() =>
          void planVersion(id, anchor, revision)
            .then(setPlan)
            .catch(() => setMissing(true))
        }
      >
        查看当时的计划 · 版本 {revision}
      </button>
    );
  }

  return (
    <section className="space-y-1.5 rounded-lg border border-line bg-surface p-3 text-[11px]">
      <strong className="block font-medium text-ink">
        保存的完整计划 · {plan.goal || "已清空"}
      </strong>
      {plan.steps.map((step, i) => (
        <p key={step.id ?? i} className="text-secondary">
          {step.done ? "已完成" : step.inProgress ? "进行中" : "待办"} ·{" "}
          <span className="text-ink">{step.text}</span>
        </p>
      ))}
    </section>
  );
}
